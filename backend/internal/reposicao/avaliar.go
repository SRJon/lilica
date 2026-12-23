// Package reposicao abre, encerra e mostra a compra de um remédio que vai
// acabar (RF-09). Cada remédio tem no máximo uma reposição em curso.
package reposicao

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/repository"
)

// Avaliar abre a reposição do remédio que entrou no prazo e dispensa a do que
// saiu dele. Chame na transação do movimento ou da alteração, depois dela e com
// a linha do remédio já travada por estoque.Travar. Repetir não altera nada.
func Avaliar(ctx context.Context, tx pgx.Tx, paciente, remedio uuid.UUID, agora time.Time) error {
	// Travar de novo não espera, e devolve o remédio só se ele é do paciente.
	r, err := estoque.Travar(ctx, tx, paciente, remedio)
	if err != nil {
		return err
	}
	q := repository.New(tx)
	fuso, err := lerFuso(ctx, q, paciente)
	if err != nil {
		return err
	}
	e, err := Estimar(ctx, tx, r, fuso, agora)
	if err != nil {
		return err
	}
	if !e.Baixo {
		return encerrar(ctx, q, r, "dispensada", agora)
	}
	emCurso, err := q.ReposicaoExisteEmCurso(ctx, repository.ReposicaoExisteEmCursoParams{PacienteID: paciente, RemedioID: remedio})
	if err != nil {
		return fmt.Errorf("procurar a reposição em curso: %w", err)
	}
	if emCurso {
		return nil
	}
	id, err := q.ReposicaoAbrir(ctx, repository.ReposicaoAbrirParams{PacienteID: paciente, RemedioID: remedio, Agora: agora})
	if err != nil {
		return fmt.Errorf("abrir a reposição: %w", err)
	}
	return aviso.Enfileirar(ctx, tx, aviso.Aviso{
		Paciente: paciente, Tipo: push.TipoReposicaoAberta, Assunto: id.String(), Para: aviso.Todos,
	})
}

// Comprar encerra a reposição em curso como comprada e avalia de novo: a compra
// insuficiente abre outra. Chame depois de gravar a entrada no estoque.
func Comprar(ctx context.Context, tx pgx.Tx, paciente, remedio uuid.UUID, agora time.Time) error {
	r, err := estoque.Travar(ctx, tx, paciente, remedio)
	if err != nil {
		return err
	}
	if err := encerrar(ctx, repository.New(tx), r, "comprada", agora); err != nil {
		return err
	}
	return Avaliar(ctx, tx, paciente, remedio, agora)
}

// encerrar não altera nada quando não há reposição em curso.
func encerrar(ctx context.Context, q *repository.Queries, r repository.Remedio, situacao string, agora time.Time) error {
	err := q.ReposicaoEncerrar(ctx, repository.ReposicaoEncerrarParams{
		Situacao: situacao, Agora: agora, PacienteID: r.PacienteID, RemedioID: r.ID,
	})
	if err != nil {
		return fmt.Errorf("encerrar a reposição como %s: %w", situacao, err)
	}
	return nil
}

func lerFuso(ctx context.Context, q *repository.Queries, paciente uuid.UUID) (*time.Location, error) {
	nome, err := q.ReposicaoFuso(ctx, paciente)
	if err != nil {
		return nil, fmt.Errorf("ler o fuso do paciente: %w", err)
	}
	fuso, err := time.LoadLocation(nome)
	if err != nil {
		return nil, fmt.Errorf("carregar o fuso do paciente: %w", err)
	}
	return fuso, nil
}

// Estimativa diz quanto o remédio ainda dura. Dias é nulo sem consumo previsto.
// Doses só existe quando o remédio é só se necessário.
type Estimativa struct {
	Dias, Doses *int
	// Baixo diz que é hora de repor.
	Baixo bool
}

// Estimar prevê o término a partir de amanhã, com o saldo que sobra depois das
// doses de hoje. Toda tela que mostra dias ou doses restantes usa esta conta, a
// mesma que abre a reposição.
func Estimar(ctx context.Context, tx pgx.Tx, r repository.Remedio, fuso *time.Location, agora time.Time) (Estimativa, error) {
	hoje := agenda.Dia(agora, fuso)
	linhas, err := repository.New(tx).ReposicaoPrescricoes(ctx, repository.ReposicaoPrescricoesParams{
		PacienteID: r.PacienteID, RemedioID: r.ID, Hoje: hoje,
	})
	if err != nil {
		return Estimativa{}, fmt.Errorf("ler as prescrições: %w", err)
	}
	prescricoes := make([]prescricao, 0, len(linhas))
	for _, linha := range linhas {
		p, err := agenda.DeLinha(linha)
		if err != nil {
			return Estimativa{}, err
		}
		prescricoes = append(prescricoes, prescricao{id: linha.ID, Prescricao: p})
	}

	saldo, err := estoque.Saldo(ctx, tx, r.ID)
	if err != nil {
		return Estimativa{}, err
	}
	pendente, err := pendenteHoje(ctx, tx, r, prescricoes, hoje, fuso)
	if err != nil {
		return Estimativa{}, err
	}
	e := prever(saldo.Sub(pendente), r, prescricoes, hoje, fuso)
	// Sem o saldo da dose de hoje, já falta remédio, mesmo que amanhã não tenha dose.
	e.Baixo = e.Baixo || pendente.IsPositive() && saldo.LessThan(pendente)
	return e, nil
}

// prever recebe o saldo que sobra depois das doses de hoje.
//
// Baixo sai da simulação de cada dia, com cada prescrição na sua vigência, e não
// da média: a data em que o remédio acaba não muda com a passagem dos dias, e a
// reposição não abre, some e reabre sozinha. A média de RF-08 só decide quando
// nada está para mudar, e serve à dose que não é diária.
func prever(saldo decimal.Decimal, r repository.Remedio, ps []prescricao, hoje time.Time, fuso *time.Location) Estimativa {
	amanha, limite := hoje.AddDate(0, 0, 1), hoje.AddDate(0, 0, int(r.PrazoAvisoDias))
	todas := make([]agenda.Prescricao, 0, len(ps))
	for _, p := range ps {
		todas = append(todas, p.Prescricao)
	}
	comHorario, seNecessario, estavel := separar(todas, amanha, limite, fuso)

	media := estoque.Prever(saldo, r, comHorario)
	e := Estimativa{Dias: media.Dias}
	// O dia depois do limite entra: durar exatamente o prazo já pede reposição.
	consumo := estoque.Consumo(todas, amanha, limite.AddDate(0, 0, 1))
	e.Baixo = consumo.IsPositive() && consumo.GreaterThan(saldo) || estavel && media.Baixo
	for _, p := range seNecessario {
		// O mínimo vale sobre o que sobra das doses com horário dentro do prazo.
		ultimo := limite
		if p.Fim != nil && p.Fim.Before(limite) {
			ultimo = *p.Fim
		}
		sobra := saldo.Sub(estoque.Consumo(todas, amanha, ultimo))
		e.Baixo = e.Baixo || estoque.Prever(sobra, r, []agenda.Prescricao{p}).Baixo
	}
	if e.Dias == nil {
		e.Doses = dosesRestantes(saldo, seNecessario)
	}
	return e
}

// separar devolve as prescrições com horário que entram na média, as só se
// necessário que contam no prazo, e se as com horário seguem iguais dali em diante.
func separar(todas []agenda.Prescricao, amanha, limite time.Time, fuso *time.Location) (comHorario, seNecessario []agenda.Prescricao, estavel bool) {
	var futuras []agenda.Prescricao // em ordem de início
	for _, p := range todas {
		futura := p.Inicio.After(amanha)
		dia := amanha
		if futura {
			dia = p.Inicio
		}
		switch {
		case !vigente(p, dia, fuso):
		case p.Tipo == agenda.SeNecessario:
			// O mínimo de doses vale desde que o início entra no prazo.
			if !dia.After(limite) {
				seNecessario = append(seNecessario, p)
			}
		case futura:
			futuras = append(futuras, p)
		default:
			comHorario = append(comHorario, p)
		}
	}
	temFim := func(p agenda.Prescricao) bool { return p.Fim != nil }
	estavel = len(futuras) == 0 && !slices.ContainsFunc(comHorario, temFim)
	if len(comHorario) == 0 && len(futuras) > 0 && !futuras[0].Inicio.After(limite) {
		comHorario = slices.DeleteFunc(slices.Clone(futuras), func(p agenda.Prescricao) bool {
			return !p.Inicio.Equal(futuras[0].Inicio)
		})
	}
	return comHorario, seNecessario, estavel
}

// prescricao junta o id à regra, para achar as doses já dadas.
type prescricao struct {
	id uuid.UUID
	agenda.Prescricao
}

// pendenteHoje soma as doses de hoje que ainda vão sair do estoque. Sem este
// desconto, a previsão contaria com um remédio que já tem destino.
func pendenteHoje(ctx context.Context, tx pgx.Tx, r repository.Remedio, ps []prescricao, hoje time.Time, fuso *time.Location) (decimal.Decimal, error) {
	de, ate := agenda.Limites(hoje, fuso)
	dadas, err := repository.New(tx).ReposicaoDosesDadas(ctx, repository.ReposicaoDosesDadasParams{
		PacienteID: r.PacienteID, RemedioID: &r.ID, De: de, Ate: ate,
	})
	if err != nil {
		return decimal.Decimal{}, fmt.Errorf("ler as doses dadas hoje: %w", err)
	}
	total := decimal.Zero
	for _, p := range ps {
		pendentes := 0
		for _, prevista := range agenda.DosesDoDia(p.Prescricao, hoje, fuso) {
			dada := slices.ContainsFunc(dadas, func(l repository.ReposicaoDosesDadasRow) bool {
				return l.PrescricaoID == p.id && l.PrevistaPara.Equal(prevista)
			})
			if !dada {
				pendentes++
			}
		}
		if pendentes == 0 {
			continue
		}
		quantidade := p.Quantidade.Mul(decimal.NewFromInt(int64(pendentes)))
		if p.Tipo == agenda.Variavel {
			// A referência é do dia inteiro. Cada horário vale uma parte igual.
			quantidade = p.ReferenciaDia.Mul(decimal.NewFromInt(int64(pendentes))).
				Div(decimal.NewFromInt(int64(len(p.Horarios))))
		}
		total = total.Add(quantidade)
	}
	return total, nil
}

// vigente diz se a prescrição vale no dia. A encerrada antes de começar, ou com
// o fim antes do início, não vale em dia nenhum.
func vigente(p agenda.Prescricao, dia time.Time, fuso *time.Location) bool {
	if dia.Before(p.Inicio) || (p.Fim != nil && dia.After(*p.Fim)) {
		return false
	}
	if p.EncerradaEm == nil {
		return true
	}
	return dia.Before(agenda.Dia(*p.EncerradaEm, fuso))
}

// dosesRestantes divide o saldo pela maior dose só se necessário, para baixo.
func dosesRestantes(saldo decimal.Decimal, ps []agenda.Prescricao) *int {
	maior := decimal.Zero
	for _, p := range ps {
		if p.Tipo == agenda.SeNecessario {
			maior = decimal.Max(maior, p.Quantidade)
		}
	}
	if !maior.IsPositive() {
		return nil
	}
	inteiras, _ := decimal.Max(saldo, decimal.Zero).QuoRem(maior, 0)
	doses := int(inteiras.IntPart())
	return &doses
}
