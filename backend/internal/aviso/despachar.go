package aviso

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/repository"
)

const (
	maximoDeTentativas = 5
	// primeiraEspera quadruplica a cada falha: 30 s, 2, 8 e 32 minutos. As cinco
	// tentativas cobrem uma queda do provedor de cerca de 40 minutos.
	primeiraEspera = 30 * time.Second
	// validadeDoLembrete é a janela do RF-11. Depois dela vale o aviso de atraso.
	validadeDoLembrete = 15 * time.Minute
	// prazoDoAviso limita os envios de um aviso a todos os aparelhos da pessoa.
	prazoDoAviso = time.Minute
	// duracaoDaReserva precisa passar de prazoDoAviso mais o pior envio, de cerca
	// de 20 s. Reserva mais curta deixaria outro despacho repetir o envio.
	duracaoDaReserva = 2 * time.Minute
	// prazoDoResultado vale para gravar o que já ocorreu, mesmo no desligamento.
	prazoDoResultado = 5 * time.Second
)

var (
	errSemAparelho = errors.New("nenhum aparelho com sessão ativa")
	errNaoApagado  = errors.New("aparelho inválido não apagado")
)

// Despachar envia os avisos que já estão na hora e devolve quantos saíram. O
// aviso sai quando ao menos um aparelho da pessoa recebe. Falha de envio adia o
// aviso e vai para o log. O erro devolvido é só do banco ou do contexto.
//
// Cada aviso é reservado, enviado e marcado sem transação aberta no envio. Uma
// queda entre enviar e marcar repete o aviso, no máximo até a quinta tentativa.
func Despachar(ctx context.Context, pool *pgxpool.Pool, emissor push.Emissor) (int, error) {
	q := repository.New(pool)
	// O limite fixo garante o fim: o aviso adiado aqui só volta no próximo despacho.
	inicio := time.Now()
	err := q.AposentarAvisos(ctx, repository.AposentarAvisosParams{
		Ate:            inicio,
		Maximo:         maximoDeTentativas,
		LembretesDesde: inicio.Add(-validadeDoLembrete),
	})
	if err != nil {
		return 0, fmt.Errorf("tirar da fila os avisos mortos: %w", err)
	}
	enviados := 0
	for {
		reservado, err := q.ReservarAviso(ctx, repository.ReservarAvisoParams{
			ReservadoAte:   time.Now().Add(duracaoDaReserva),
			Maximo:         maximoDeTentativas,
			Ate:            inicio,
			LembretesDesde: time.Now().Add(-validadeDoLembrete),
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return enviados, nil
		}
		if err != nil {
			return enviados, fmt.Errorf("reservar o aviso: %w", err)
		}
		saiu, err := processar(ctx, q, emissor, reservado)
		if saiu {
			enviados++
		}
		if err != nil {
			return enviados, err
		}
	}
}

// processar envia um aviso reservado e grava o resultado.
func processar(ctx context.Context, q *repository.Queries, emissor push.Emissor, a repository.ReservarAvisoRow) (bool, error) {
	saiu, falha, err := entregar(ctx, q, emissor, a)
	if err != nil {
		// Sem banco não há o que gravar. A reserva acaba, e o aviso volta sozinho.
		return false, err
	}

	gravacao, cancelar := context.WithTimeout(context.WithoutCancel(ctx), prazoDoResultado)
	defer cancelar()
	if saiu {
		if err := q.MarcarAvisoEnviado(gravacao, repository.MarcarAvisoEnviadoParams{ID: a.ID, EnviadaEm: time.Now()}); err != nil {
			return true, fmt.Errorf("marcar o aviso enviado: %w", err)
		}
		return true, nil
	}
	// O texto do erro de push é fixo e não traz token nem dado da pessoa.
	slog.WarnContext(ctx, "aviso_nao_enviado",
		"aviso", a.ID, "tipo", a.Tipo, "tentativa", a.Tentativas, "desistiu", a.Tentativas >= maximoDeTentativas, "motivo", falha)
	err = q.AdiarAviso(gravacao, repository.AdiarAvisoParams{
		ID:         a.ID,
		Tentativas: a.Tentativas,
		ProximaEm:  time.Now().Add(primeiraEspera << (2 * (a.Tentativas - 1))),
	})
	if err != nil {
		return false, fmt.Errorf("adiar o aviso: %w", err)
	}
	return false, nil
}

// entregar manda o aviso a cada aparelho da pessoa. Um que receba basta: repetir
// por causa de outro aparelho encheria de avisos iguais o que funciona. `falha` é
// o motivo do envio, e `err` é só do banco.
func entregar(ctx context.Context, q *repository.Queries, emissor push.Emissor, a repository.ReservarAvisoRow) (saiu bool, falha, err error) {
	ctx, cancelar := context.WithTimeout(ctx, prazoDoAviso)
	defer cancelar()
	aparelhos, err := q.AparelhosDoAviso(ctx, repository.AparelhosDoAvisoParams{
		UsuarioID:  a.DestinatarioID,
		PacienteID: a.PacienteID,
		Agora:      time.Now(),
	})
	if err != nil {
		return false, nil, fmt.Errorf("listar os aparelhos: %w", err)
	}
	falha = errSemAparelho
	for _, aparelho := range aparelhos {
		if ctx.Err() != nil {
			return saiu, ctx.Err(), nil
		}
		err := emissor.Enviar(ctx, aparelho.Token, push.Tipo(a.Tipo))
		switch {
		case err == nil:
			saiu = true
		case errors.Is(err, push.ErrTokenInvalido):
			// Se não der para apagar agora, o próximo aviso tenta de novo.
			if err := q.ApagarAparelhoInvalido(ctx, repository.ApagarAparelhoInvalidoParams{ID: aparelho.ID, Token: aparelho.Token}); err != nil {
				falha = errNaoApagado
			}
		default:
			falha = err
		}
	}
	return saiu, falha, nil
}
