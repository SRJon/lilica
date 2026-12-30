package dose

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/repository"
)

// paradas são as paradas de um paciente que pesam num dia, de todos os remédios.
type paradas []repository.Parada

// paradasDoDia lê até agora: a parada de hoje também tira a dose de ontem. Começa um dia
// antes, por causa da dose adiantada na virada do dia.
func paradasDoDia(ctx context.Context, q *repository.Queries, m acesso.Membro, dia, agora time.Time) (paradas, error) {
	de, ate := limites(dia, m.Fuso)
	if agora.After(ate) {
		ate = agora
	}
	return lerParadas(ctx, q, m.Paciente, de.AddDate(0, 0, -1), ate)
}

func lerParadas(ctx context.Context, q *repository.Queries, paciente uuid.UUID, de, ate time.Time) (paradas, error) {
	linhas, err := q.ParadasDoPeriodo(ctx, repository.ParadasDoPeriodoParams{PacienteID: paciente, De: de, Ate: ate})
	if err != nil {
		return nil, fmt.Errorf("ler as paradas: %w", err)
	}
	lidas := make(paradas, 0, len(linhas))
	for _, l := range linhas {
		lidas = append(lidas, l.Parada)
	}
	return lidas, nil
}

// tira diz se a dose sai da lista (RF-40). Vale a criação da prescrição, e não
// `parada_id`: a trocada antes da parada fica sem ele, e também sai (RF-58).
func (ps paradas) tira(p repository.Prescricao, relatos []Relato) bool {
	return !temRegistro(relatos) && slices.ContainsFunc(ps, func(d repository.Parada) bool {
		return d.RemedioID == p.RemedioID && !d.Desfeita && !p.CriadaEm.After(d.ParadoEm)
	})
}

// motivo diz por que a dose pede conferência, ou vazio. A parada vence a mudança.
func (ps paradas) motivo(remedio uuid.UUID, prevista time.Time, mudou map[uuid.UUID]bool) string {
	switch {
	case ps.desfeitaEm(remedio, prevista):
		return PorParada
	case mudou[remedio]:
		return PorMudanca
	}
	return ""
}

// desfeitaEm diz se o horário cai em alguma parada desfeita do remédio (RF-45). A hora da
// parada está dentro, e a da volta está fora.
func (ps paradas) desfeitaEm(remedio uuid.UUID, prevista time.Time) bool {
	return slices.ContainsFunc(ps, func(d repository.Parada) bool {
		return d.RemedioID == remedio && d.Desfeita && !prevista.Before(d.ParadoEm) && prevista.Before(*d.VoltouEm)
	})
}

// adiantada acha a dose dada da prescrição de antes da parada, com horário a partir da
// volta com dose nova (RF-66). A nova prevê a dela no mesmo dia, e as duas somariam.
func (ps paradas) adiantada(r Relato) bool {
	prevista := r.Registro.PrevistaPara
	if prevista == nil || !foiDada(r.Registro) {
		return false
	}
	return slices.ContainsFunc(ps, func(d repository.Parada) bool {
		return d.RemedioID == *r.Registro.RemedioID && d.VoltouEm != nil && !d.Desfeita &&
			!r.PrescricaoCriadaEm.After(d.ParadoEm) && !prevista.Before(*d.VoltouEm)
	})
}

// depoisDaParada diz se o horário já não era da prescrição que uma parada encerrou.
func depoisDaParada(p repository.Prescricao, prevista time.Time) bool {
	return p.ParadaID != nil && !prevista.Before(*p.EncerradaEm)
}

// alcance é o que as paradas do remédio e a troca dizem de um envio.
type alcance struct {
	// parada é a que valia na hora do fato. Nula, o remédio estava em uso.
	parada *repository.ParadasDoPeriodoRow
	// podePerguntar diz que a parada pesa neste envio, e a confirmação dela é aceita.
	podePerguntar bool
	// temOutra diz que a prescrição já tem outra no lugar, pela troca ou pela volta.
	temOutra bool
}

// lerAlcance compara a hora do fato, e não a prevista, com as paradas do remédio (RF-42). A
// prescrição presa a uma parada não volta mais, então nela o corte é só o início. Nas outras,
// vale o intervalo: o desfazer solta a prescrição, e a trocada antes nunca foi presa.
// Quem chama já travou o remédio.
func lerAlcance(ctx context.Context, tx pgx.Tx, m acesso.Membro, e Entrada, p repository.Prescricao, agora time.Time) (alcance, error) {
	// Um dia a mais: `agora` é de antes da trava, e uma parada pode ter entrado na espera.
	linhas, err := repository.New(tx).ParadasDoPeriodo(ctx, repository.ParadasDoPeriodoParams{
		PacienteID: m.Paciente, De: time.Time{}, Ate: agora.AddDate(0, 0, 1),
	})
	if err != nil {
		return alcance{}, fmt.Errorf("ler as paradas do envio: %w", err)
	}
	a := alcance{temOutra: p.SubstituidaPor != nil}
	for i, l := range linhas {
		d := l.Parada
		if d.RemedioID != p.RemedioID {
			continue
		}
		presa := p.ParadaID != nil && *p.ParadaID == d.ID
		if presa && d.VoltouEm != nil {
			a.temOutra = true
		}
		// As linhas vêm em ordem de hora, e a última que serve é a mais recente.
		if !e.OcorridoEm.Before(d.ParadoEm) && (presa || d.VoltouEm == nil || e.OcorridoEm.Before(*d.VoltouEm)) {
			a.parada = &linhas[i]
		}
	}
	a.podePerguntar = p.ParadaID != nil || a.parada != nil
	return a, nil
}

// SemRegistro lista as doses que a ficha do remédio oferece para registrar, até alguém
// registrar, com o remédio parado ou em uso. Cada parada soma as dela: ver naFicha.
func SemRegistro(ctx context.Context, tx pgx.Tx, m acesso.Membro, remedio uuid.UUID, agora time.Time) ([]DoseJSON, error) {
	todas, err := lerParadas(ctx, repository.New(tx), m.Paciente, time.Time{}, agora)
	if err != nil {
		return nil, err
	}
	doRemedio := slices.DeleteFunc(todas, func(d repository.Parada) bool { return d.RemedioID != remedio })
	saida := []DoseJSON{}
	for _, dia := range doRemedio.diasDaFicha(m.Fuso) {
		doses, err := listarDia(ctx, tx, m, dia, agora, true)
		if err != nil {
			return nil, err
		}
		for _, d := range doses {
			if d.Remedio == remedio && !temRegistro(d.Relatos) && doRemedio.naFicha(d, m.Fuso) {
				saida = append(saida, montarDose(d))
			}
		}
	}
	return saida, nil
}

// naFicha diz se alguma parada do remédio põe a dose na ficha. A desfeita põe as de dentro
// dela (RF-45). A aberta e a que voltou com dose nova põem as vencidas antes dela, no dia
// dela e na véspera, das prescrições que ela alcançou (RF-41). O corte pela hora da parada
// já vem de depoisDaParada.
func (ps paradas) naFicha(d DoseDoDia, fuso *time.Location) bool {
	return ps.desfeitaEm(d.Remedio, d.PrevistaPara) || slices.ContainsFunc(ps, func(p repository.Parada) bool {
		return !p.Desfeita && !d.criada.After(p.ParadoEm) &&
			!diaCivil(d.PrevistaPara, fuso).Before(diaCivil(p.ParadoEm, fuso).AddDate(0, 0, -1))
	})
}

// diasDaFicha são os dias que podem ter dose de naFicha, em ordem e sem repetir.
func (ps paradas) diasDaFicha(fuso *time.Location) []time.Time {
	dias := []time.Time{}
	for _, d := range ps {
		de := diaCivil(d.ParadoEm, fuso)
		ate := de
		if d.Desfeita {
			ate = diaCivil(*d.VoltouEm, fuso)
		} else {
			de = de.AddDate(0, 0, -1)
		}
		for dia := de; !dia.After(ate); dia = dia.AddDate(0, 0, 1) {
			dias = append(dias, dia)
		}
	}
	slices.SortFunc(dias, time.Time.Compare)
	return slices.CompactFunc(dias, time.Time.Equal)
}
