package agendador

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/dose"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/repository"
)

// esperaDaConferencia conta da volta, e dá tempo de registrar a dose antes do aviso (RF-59).
const esperaDaConferencia = 15 * time.Minute

// avisarParadas cuida das doses que caíram numa parada desfeita. A que nunca teve relato
// pede a toda a equipe que confira, uma vez por parada (RF-59). A de relato anulado gera
// os avisos comuns (RF-67). O alcance conta da volta, e a busca começa no dia da parada: a
// dose pode ter mais de 24 horas (RF-60).
func avisarParadas(ctx context.Context, tx pgx.Tx, p paciente, agora time.Time) error {
	desfeitas, err := repository.New(tx).ParadasDesfeitasEntre(ctx, repository.ParadasDesfeitasEntreParams{
		PacienteID: p.id, De: agora.Add(-alcance), Ate: agora,
	})
	if err != nil {
		return fmt.Errorf("listar as paradas desfeitas: %w", err)
	}
	if len(desfeitas) == 0 {
		return nil
	}
	fuso, err := time.LoadLocation(p.fuso)
	if err != nil {
		return fmt.Errorf("ler o fuso do paciente: %w", err)
	}
	m := acesso.Membro{Paciente: p.id, Fuso: fuso}
	porDia := map[time.Time][]dose.DoseDoDia{} // paradas do mesmo dia leem a lista uma vez
	for _, parada := range desfeitas {
		ultimo := diaCivil(*parada.VoltouEm, fuso)
		for dia := diaCivil(parada.ParadoEm, fuso); !dia.After(ultimo); dia = dia.AddDate(0, 0, 1) {
			if _, lido := porDia[dia]; !lido {
				if porDia[dia], err = dose.DoDia(ctx, tx, m, dia, agora); err != nil {
					return err
				}
			}
			if err := avisarParada(ctx, tx, p, parada, porDia[dia], agora); err != nil {
				return err
			}
		}
	}
	return nil
}

// avisarParada passa por todas as doses do dia, porque uma pode pedir conferência e a outra,
// o aviso comum. A que também passa por avisarDoses tem o mesmo Assunto, e não avisa duas vezes.
func avisarParada(ctx context.Context, tx pgx.Tx, p paciente, parada repository.Parada, doses []dose.DoseDoDia, agora time.Time) error {
	conferir := false
	for _, d := range doses {
		if !semRegistro(d) || !dentroDa(parada, d) {
			continue
		}
		if esperaConferencia(d) {
			conferir = true
			continue
		}
		if err := avisarDose(ctx, tx, p, d, agora.Sub(d.PrevistaPara)); err != nil {
			return err
		}
	}
	if !conferir || agora.Sub(*parada.VoltouEm) < esperaDaConferencia {
		return nil
	}
	return aviso.Enfileirar(ctx, tx, aviso.Aviso{
		Paciente: p.id, Tipo: push.TipoConferirParada, Assunto: parada.ID.String(), Para: aviso.Todos,
	})
}

// esperaConferencia diz se a dose caiu numa parada desfeita e nunca teve relato. Ela só
// gera o aviso da parada (RF-45). O relato anulado a devolve aos avisos comuns (RF-67), e
// a dose a conferir por mudança nunca sai deles (RF-66).
func esperaConferencia(d dose.DoseDoDia) bool {
	return d.ConferirPor == dose.PorParada && len(d.Registros) == 0
}

// dentroDa diz se a dose é do remédio e do intervalo desta parada. A hora da parada está
// dentro, e a da volta está fora, como na lista do dia.
func dentroDa(parada repository.Parada, d dose.DoseDoDia) bool {
	return d.Remedio == parada.RemedioID && !d.PrevistaPara.Before(parada.ParadoEm) && d.PrevistaPara.Before(*parada.VoltouEm)
}
