package prescricao

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/historico"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// troca é o pedido de substituir uma prescrição.
type troca struct {
	id           uuid.UUID
	motivo       string
	comecarAgora bool
	// primeiroDia são os horários que valem hoje com comecarAgora.
	primeiroDia []string
	// montar devolve os campos informados da nova, a partir da atual.
	montar func(context.Context, pgx.Tx, repository.PrescricaoLerRow) (repository.Prescricao, error)
}

// trocar substitui a prescrição por outra da mesma série. A troca comum vale a
// partir de amanhã. Com comecarAgora, a série para de gerar dose na hora.
// Repetir o id devolve a prescrição gravada, com `criada` falso (RF-07).
func trocar(ctx context.Context, tx pgx.Tx, m acesso.Membro, prescricao uuid.UUID, t troca, agora relogio) (l repository.PrescricaoLerRow, criada bool, err error) {
	atual, err := lerDoCaminho(ctx, tx, m.Paciente, prescricao)
	if err != nil {
		return l, false, err
	}
	if _, err := estoque.Travar(ctx, tx, m.Paciente, atual.Prescricao.RemedioID); err != nil {
		return l, false, err
	}
	l, achou, err := procurarRepetida(ctx, tx, m, t.id, func(p repository.PrescricaoLerRow) bool {
		return p.AnteriorID != nil && *p.AnteriorID == prescricao
	})
	if err != nil || achou {
		return l, false, err
	}
	if atual, err = lerParaTrocar(ctx, tx, atual.Prescricao); err != nil {
		return l, false, err
	}
	nova, err := t.montar(ctx, tx, atual)
	if err != nil {
		return l, false, err
	}
	instante := agora()
	nova.ID, nova.SerieID, nova.RemedioID = t.id, atual.Prescricao.SerieID, atual.Prescricao.RemedioID
	hoje := diaCivil(instante, m.Fuso)
	nova.Inicio = hoje.AddDate(0, 0, 1)
	if t.comecarAgora {
		nova.Inicio, nova.HorariosPrimeiroDia = hoje, t.primeiroDia
		// Num dia da semana fora da nova, o horário marcado sumiria em silêncio.
		if len(t.primeiroDia) > 0 && !slices.Contains(nova.DiasSemana, int16(hoje.Weekday())) {
			return l, false, campoInvalido("horarios_primeiro_dia")
		}
	}
	if err := parar(ctx, tx, atual.Prescricao, t, instante, hoje); err != nil {
		return l, false, err
	}
	l, err = gravar(ctx, tx, m, nova, &atual, t.motivo, instante, historico.Gravar)
	return l, err == nil, err
}

// lerParaTrocar relê a prescrição depois da trava, porque outra troca ou outra parada
// pode ter terminado durante a espera. A encerrada por uma parada só aceita troca se o
// desfazer a reabriu: depois da volta com dose nova, trocá-la daria dose dupla.
func lerParaTrocar(ctx context.Context, tx pgx.Tx, p repository.Prescricao) (repository.PrescricaoLerRow, error) {
	// Vem antes de `prescricao_desatualizada`, porque a parada também encerra a prescrição.
	if err := recusarParado(ctx, tx, p.PacienteID, p.RemedioID); err != nil {
		return repository.PrescricaoLerRow{}, err
	}
	atual, err := lerDoCaminho(ctx, tx, p.PacienteID, p.ID)
	if err != nil {
		return atual, err
	}
	if atual.Prescricao.SubstituidaPor != nil || atual.Prescricao.ParadaID != nil {
		return atual, web.Falha(http.StatusConflict, "prescricao_desatualizada", "")
	}
	return atual, nil
}

// parar encerra a série e marca a atual como substituída. A marca vem antes da
// inserção da nova, porque o banco só aceita uma sem substituta por série.
func parar(ctx context.Context, tx pgx.Tx, atual repository.Prescricao, t troca, agora, hoje time.Time) error {
	q := repository.New(tx)
	var err error
	if t.comecarAgora {
		err = q.PrescricaoEncerrarSerie(ctx, repository.PrescricaoEncerrarSerieParams{
			Agora: agora, PacienteID: atual.PacienteID, SerieID: atual.SerieID, Hoje: hoje,
		})
	} else {
		err = q.PrescricaoFecharSerie(ctx, repository.PrescricaoFecharSerieParams{
			Hoje: hoje, PacienteID: atual.PacienteID, SerieID: atual.SerieID,
		})
	}
	if err != nil {
		return fmt.Errorf("encerrar a prescrição antiga: %w", err)
	}
	err = q.PrescricaoSubstituir(ctx, repository.PrescricaoSubstituirParams{Nova: t.id, PacienteID: atual.PacienteID, ID: atual.ID})
	if err != nil {
		return fmt.Errorf("marcar a prescrição substituída: %w", err)
	}
	return nil
}

func lerDoCaminho(ctx context.Context, tx pgx.Tx, paciente, id uuid.UUID) (repository.PrescricaoLerRow, error) {
	l, err := ler(ctx, tx, paciente, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return l, naoEncontrada()
	}
	return l, err
}

// entradaDaTroca é o esquema `PrescricaoAlterada` do contrato.
type entradaDaTroca struct {
	ID                  uuid.UUID `json:"id"`
	Motivo              string    `json:"motivo"`
	ComecarAgora        *bool     `json:"comecar_agora"`
	HorariosPrimeiroDia []string  `json:"horarios_primeiro_dia"`
	regra
}

// validar exige `horarios_primeiro_dia` quando a nova começa agora com horário.
// Sem ele, a dose já dada voltaria como pendente. O motivo é do historico.Gravar.
func (e entradaDaTroca) validar() error {
	if e.ID == uuid.Nil {
		return campoInvalido("id")
	}
	if e.ComecarAgora == nil {
		return campoInvalido("comecar_agora")
	}
	if err := e.regra.validar(); err != nil {
		return err
	}
	exigido := *e.ComecarAgora && e.Tipo != agenda.SeNecessario
	contido := !slices.ContainsFunc(e.HorariosPrimeiroDia, func(h string) bool { return !slices.Contains(e.Horarios, h) })
	if exigido != (e.HorariosPrimeiroDia != nil) || !contido || !horariosValidos(e.HorariosPrimeiroDia) {
		return campoInvalido("horarios_primeiro_dia")
	}
	return nil
}

func (e entradaDaTroca) troca() troca {
	return troca{
		id: e.ID, motivo: e.Motivo, comecarAgora: *e.ComecarAgora, primeiroDia: e.HorariosPrimeiroDia,
		montar: func(context.Context, pgx.Tx, repository.PrescricaoLerRow) (repository.Prescricao, error) {
			return e.regra.linha(), nil
		},
	}
}

// entradaDaVolta é o esquema `VoltaDePrescricao` do contrato.
type entradaDaVolta struct {
	ID     uuid.UUID `json:"id"`
	Motivo string    `json:"motivo"`
}

func (e entradaDaVolta) validar() error {
	if e.ID == uuid.Nil {
		return campoInvalido("id")
	}
	return nil
}

func (e entradaDaVolta) troca() troca {
	return troca{id: e.ID, motivo: e.Motivo, montar: copiarAnterior}
}

// copiarAnterior repete o que a pessoa informou na anterior, com o último dia que
// ela marcou. O início e os horários do primeiro dia não passam para a cópia.
func copiarAnterior(ctx context.Context, tx pgx.Tx, atual repository.PrescricaoLerRow) (repository.Prescricao, error) {
	if atual.AnteriorID == nil {
		return repository.Prescricao{}, campoInvalido("prescricao")
	}
	l, err := ler(ctx, tx, atual.Prescricao.PacienteID, *atual.AnteriorID)
	if err != nil {
		return repository.Prescricao{}, err
	}
	a := l.Prescricao
	return repository.Prescricao{
		Tipo: a.Tipo, Quantidade: a.Quantidade, Horarios: a.Horarios, DiasSemana: a.DiasSemana,
		IntervaloMinimoMin: a.IntervaloMinimoMin, MaximoDia: a.MaximoDia, Orientacao: a.Orientacao, ReferenciaDia: a.ReferenciaDia,
		Fim: a.FimPrevisto,
	}, nil
}
