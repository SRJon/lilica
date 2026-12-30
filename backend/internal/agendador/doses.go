package agendador

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/dose"
	"github.com/SRJon/lilica/backend/internal/push"
)

const (
	atrasoDaEquipe      = 15 * time.Minute // RF-28
	atrasoDoResponsavel = 30 * time.Minute // RF-10
	// alcance é até onde o passo olha para trás. Ele cobre a virada do dia e o
	// servidor que ficou parado.
	alcance = 24 * time.Hour
)

// avisarDoses avisa sobre as doses das últimas 24 horas que ainda não têm registro. A que
// caiu numa parada desfeita fica com avisarParadas.
func avisarDoses(ctx context.Context, tx pgx.Tx, p paciente, agora time.Time) error {
	fuso, err := time.LoadLocation(p.fuso)
	if err != nil {
		return fmt.Errorf("ler o fuso do paciente: %w", err)
	}
	m := acesso.Membro{Paciente: p.id, Fuso: fuso}
	hoje := diaCivil(agora, fuso)
	for dia := diaCivil(agora.Add(-alcance), fuso); !dia.After(hoje); dia = dia.AddDate(0, 0, 1) {
		doses, err := dose.DoDia(ctx, tx, m, dia, agora)
		if err != nil {
			return err
		}
		for _, d := range doses {
			if !semRegistro(d) || esperaConferencia(d) {
				continue
			}
			atraso := agora.Sub(d.PrevistaPara)
			if atraso < 0 || atraso > alcance {
				continue
			}
			if err := avisarDose(ctx, tx, p, d, atraso); err != nil {
				return err
			}
		}
	}
	return nil
}

// semRegistro diz se ninguém relatou a dose. A que pede conferência também não
// foi dada (RF-32). Recusa e dose não dada contam como registro (RF-10).
func semRegistro(d dose.DoseDoDia) bool {
	switch d.Situacao {
	case dose.Pendente, dose.Atrasada, dose.ConferirAntes:
		return true
	}
	return false
}

// avisarDose enfileira os avisos comuns que o atraso pede. Quem chama decide o alcance.
func avisarDose(ctx context.Context, tx pgx.Tx, p paciente, d dose.DoseDoDia, atraso time.Duration) error {
	a := aviso.Aviso{
		Paciente: p.id,
		// Um aviso por horário, e não por dose: o push não diz o remédio, e cinco
		// avisos iguais às 8h ensinam a ignorar todos. A tela mostra o que falta.
		Assunto: assunto(d),
	}
	if atraso < atrasoDaEquipe {
		a.Tipo, a.Para = push.TipoLembreteDose, aviso.PlantaoOuTodas
		return aviso.Enfileirar(ctx, tx, a)
	}
	a.Tipo, a.Para = push.TipoDoseAtrasada, aviso.Cuidadoras
	if err := aviso.Enfileirar(ctx, tx, a); err != nil {
		return err
	}
	if atraso < atrasoDoResponsavel {
		return nil
	}
	a.Tipo, a.Para = push.TipoDoseSemRegistro, aviso.Responsaveis
	return aviso.Enfileirar(ctx, tx, a)
}

// assunto junta as doses do mesmo horário. A que voltou a faltar por anulação avisa
// à parte, uma vez por anulação: antes ela aparecia como registrada.
func assunto(d dose.DoseDoDia) string {
	horario := strconv.FormatInt(d.PrevistaPara.Unix(), 10)
	if n := len(d.Registros); n > 0 { // dose sem registro só tem relato anulado
		return fmt.Sprintf("%s:%s:%d", horario, d.Prescricao, n)
	}
	return horario
}

// diaCivil é agenda.Dia, com o nome que o pacote usa.
func diaCivil(instante time.Time, fuso *time.Location) time.Time { return agenda.Dia(instante, fuso) }
