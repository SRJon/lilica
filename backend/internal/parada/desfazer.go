package parada

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/reposicao"
)

// PrazoParaDesfazer conta da hora da parada. O instante exato do fim ainda vale.
const PrazoParaDesfazer = 24 * time.Hour

// Desfazer devolve a mesma dose e os mesmos horários de antes da parada (RF-44).
// Repetir o pedido não grava nada e volta sem erro (RF-51). O relógio é lido só
// depois da trava, para o pedido que esperou não passar do prazo.
func Desfazer(ctx context.Context, tx pgx.Tx, m acesso.Membro, remedio, id uuid.UUID, confirmaNome bool, relogio func() time.Time) error {
	if _, err := estoque.Travar(ctx, tx, m.Paciente, remedio); err != nil {
		return err
	}
	p, err := ler(ctx, tx, m.Paciente, remedio, id)
	if err != nil {
		return err
	}
	agora := relogio()
	switch {
	case p.Desfeita:
		return nil
	case p.VoltouEm != nil:
		return emUso()
	case agora.After(p.ParadoEm.Add(PrazoParaDesfazer)):
		return conflito("prazo_encerrado")
	}
	if err := Voltar(ctx, tx, m, Volta{Parada: p, Desfeita: true, ConfirmaNome: confirmaNome, Agora: agora}); err != nil {
		return err
	}
	return reposicao.Avaliar(ctx, tx, m.Paciente, remedio, agora)
}
