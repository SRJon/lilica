// Package agendador avisa a equipe sobre o que o tempo faz acontecer. Nenhum
// aviso nem log daqui leva nome de remédio, nome de pessoa ou conteúdo.
package agendador

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/plantao"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/repository"
)

const (
	entrePassos    = time.Minute
	entreDespachos = 5 * time.Second
	// prazoDaRotina impede que uma trava num paciente segure os avisos dos outros.
	prazoDaRotina = 30 * time.Second
)

var errPanico = errors.New("agendador: pânico")

// paciente é a linha da tabela, com o fuso ainda em texto: um fuso inválido
// falha dentro da rotina, só para o dono dele.
type paciente struct {
	id   uuid.UUID
	fuso string
}

// rotina é uma conferência que cada passo faz em cada paciente, em transação
// própria. O passo se repete a cada minuto, então a rotina não pode avisar duas
// vezes: o Assunto do aviso identifica o fato.
type rotina struct {
	nome     string
	executar func(ctx context.Context, tx pgx.Tx, p paciente, agora time.Time) error
}

// Agendador enfileira os avisos na hora certa e despacha a fila.
type Agendador struct {
	pool    *pgxpool.Pool
	emissor push.Emissor
	relogio func() time.Time
	// urgentes passam por todos os pacientes antes das outras: remédio travado ou
	// conta demorada não pode atrasar o lembrete de dose de ninguém.
	urgentes, rotinas []rotina
	// avaliados guarda o último dia em que cada remédio foi avaliado. Só o passo
	// usa. Fica na memória porque repetir a avaliação depois de subir de novo não
	// altera nada.
	avaliados map[uuid.UUID]time.Time

	entrePassos, entreDespachos time.Duration
}

// Novo monta o agendador parado. O relógio decide quais doses avisam.
func Novo(pool *pgxpool.Pool, emissor push.Emissor, relogio func() time.Time) *Agendador {
	return &Agendador{
		pool: pool, emissor: emissor, relogio: relogio,
		urgentes: []rotina{{"doses", avisarDoses}, {"paradas", avisarParadas}},
		rotinas: []rotina{
			{"resumo", avisarResumo},
			{"reposicoes", avisarReposicoes},
			{"frascos", avisarFrascos},
		},
		avaliados:   map[uuid.UUID]time.Time{},
		entrePassos: entrePassos, entreDespachos: entreDespachos,
	}
}

// Iniciar executa o passo e o despacho até o contexto acabar, e só volta quando
// os dois param. Quem chama espera a volta antes de fechar o pool. Os laços são
// separados porque um provedor de push lento não pode atrasar o passo.
func (a *Agendador) Iniciar(ctx context.Context) {
	var lacos sync.WaitGroup
	lacos.Go(func() {
		repetir(ctx, a.entrePassos, func() {
			_ = a.Passo(ctx) // o Passo já pôs cada falha no log
		})
	})
	lacos.Go(func() {
		repetir(ctx, a.entreDespachos, func() {
			err := semPanico(func() error {
				_, err := aviso.Despachar(ctx, a.pool, a.emissor)
				return err
			})
			if err != nil && ctx.Err() == nil {
				registrarFalha(ctx, "despacho", uuid.Nil, err)
			}
		})
	})
	lacos.Wait()
}

// Passo termina os plantões vencidos e executa cada rotina em cada paciente, uma
// volta completa. A falha de uma vai para o log e não impede as outras. O erro
// devolvido junta todas.
func (a *Agendador) Passo(ctx context.Context) error {
	agora := a.relogio()
	var falhas []error
	err := a.emTransacao(ctx, prazoDaRotina, func(ctx context.Context, tx pgx.Tx) error {
		_, err := plantao.Vencer(ctx, tx, agora)
		return err
	})
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		registrarFalha(ctx, "plantoes", uuid.Nil, err)
		falhas = append(falhas, err)
	}

	leitura, cancelar := context.WithTimeout(ctx, prazoDaRotina)
	defer cancelar()
	linhas, err := repository.New(a.pool).AgendadorPacientes(leitura)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		registrarFalha(ctx, "pacientes", uuid.Nil, err)
		return errors.Join(append(falhas, fmt.Errorf("listar os pacientes: %w", err))...)
	}
	etapas := []func(paciente) []error{
		func(p paciente) []error { return a.executar(ctx, a.urgentes, p, agora) },
		// A avaliação vem antes das rotinas: a reposição que ela dispensa não chega
		// a avisar que está parada.
		func(p paciente) []error {
			return append(a.avaliar(ctx, p, agora), a.executar(ctx, a.rotinas, p, agora)...)
		},
	}
	for _, etapa := range etapas {
		for _, l := range linhas {
			falhas = append(falhas, etapa(paciente{id: l.ID, fuso: l.Fuso})...)
			if ctx.Err() != nil {
				return ctx.Err() // parar não é falha do paciente
			}
		}
	}
	return errors.Join(falhas...)
}

// executar passa as rotinas em um paciente. A falha de uma não impede as outras.
func (a *Agendador) executar(ctx context.Context, rotinas []rotina, p paciente, agora time.Time) []error {
	var falhas []error
	for _, r := range rotinas {
		err := a.emTransacao(ctx, prazoDaRotina, func(ctx context.Context, tx pgx.Tx) error {
			return r.executar(ctx, tx, p, agora)
		})
		if ctx.Err() != nil {
			return falhas
		}
		if err != nil {
			falhas = append(falhas, falhaDoPaciente(ctx, r.nome, p, err))
		}
	}
	return falhas
}

// falhaDoPaciente põe a falha no log e a devolve com a rotina e o paciente.
func falhaDoPaciente(ctx context.Context, rotina string, p paciente, err error) error {
	registrarFalha(ctx, rotina, p.id, err)
	return fmt.Errorf("rotina %s do paciente %s: %w", rotina, p.id, err)
}

// emTransacao limita o tempo de fn e troca o pânico dela por erro.
func (a *Agendador) emTransacao(ctx context.Context, prazo time.Duration, fn func(context.Context, pgx.Tx) error) error {
	ctx, cancelar := context.WithTimeout(ctx, prazo)
	defer cancelar()
	return semPanico(func() error {
		return banco.EmTransacao(ctx, a.pool, func(tx pgx.Tx) error { return fn(ctx, tx) })
	})
}

// repetir chama fn agora e a cada intervalo, até o contexto acabar. Volta que
// passa do intervalo não acumula outras.
func repetir(ctx context.Context, intervalo time.Duration, fn func()) {
	tique := time.NewTicker(intervalo)
	defer tique.Stop()
	for ctx.Err() == nil {
		fn()
		select {
		case <-ctx.Done():
		case <-tique.C:
		}
	}
}

// semPanico troca o pânico por erro. Só o tipo sai, porque o valor pode levar
// conteúdo.
func semPanico(fn func() error) (err error) {
	defer func() {
		if v := recover(); v != nil {
			err = fmt.Errorf("%w: %T", errPanico, v)
		}
	}()
	return fn()
}

// registrarFalha põe no log o tipo do erro, nunca o texto dele: o do banco pode
// citar o valor recusado.
func registrarFalha(ctx context.Context, etapa string, paciente uuid.UUID, err error) {
	campos := []any{"etapa", etapa, "tipo", tipoDaFalha(err)}
	if paciente != uuid.Nil {
		campos = append(campos, "paciente", paciente)
	}
	slog.ErrorContext(ctx, "agendador_falhou", campos...)
}

func tipoDaFalha(err error) string {
	if errors.Is(err, errPanico) {
		return err.Error() // texto nosso, só com o tipo do pânico
	}
	if pg, ok := errors.AsType[*pgconn.PgError](err); ok {
		return "sqlstate " + pg.Code
	}
	for causa := errors.Unwrap(err); causa != nil; causa = errors.Unwrap(err) {
		err = causa
	}
	return fmt.Sprintf("%T", err)
}
