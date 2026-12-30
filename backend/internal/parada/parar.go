package parada

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/historico"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/reposicao"
	"github.com/SRJon/lilica/backend/internal/repository"
)

// Pedido é o envio de quem para de usar um remédio. O ID nasce no app.
type Pedido struct {
	ID, Remedio uuid.UUID
	Motivo      string
}

// Parar encerra as doses do remédio, dispensa a reposição e avisa a equipe (RF-39).
// Repetir o pedido, ou parar o remédio já parado, não grava nada e volta com `nova`
// falso (RF-51). O relógio é lido só depois da trava. Se voltar erro, a transação
// precisa ser desfeita.
func Parar(ctx context.Context, tx pgx.Tx, m acesso.Membro, p Pedido, relogio func() time.Time) (nova bool, err error) {
	if _, err := estoque.Travar(ctx, tx, m.Paciente, p.Remedio); err != nil {
		return false, err
	}
	repetido, err := jaEnviado(ctx, tx, m, p)
	if err != nil || repetido {
		return false, err
	}
	aberta, err := Aberta(ctx, tx, m.Paciente, p.Remedio)
	if err != nil || aberta != nil {
		return false, err
	}
	if err := gravar(ctx, tx, m, p, relogio()); err != nil {
		return false, err
	}
	return true, nil
}

// jaEnviado diz se o pedido já foi gravado, mesmo que o remédio já tenha voltado. A
// parada achada pode ser de outra família, então nada dela sai daqui, nem no erro.
func jaEnviado(ctx context.Context, tx pgx.Tx, m acesso.Membro, p Pedido) (bool, error) {
	achada, err := repository.New(tx).ParadaPorID(ctx, p.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("procurar o id da parada: %w", err)
	}
	// O remédio já foi travado no paciente do pedido, então ele separa as famílias.
	if achada.AutorID != m.Usuario || achada.RemedioID != p.Remedio {
		return false, idEmUso()
	}
	return true, nil
}

func gravar(ctx context.Context, tx pgx.Tx, m acesso.Membro, p Pedido, agora time.Time) error {
	paradoEm := agora.UTC()
	// O histórico vem primeiro porque é ele que recusa o motivo inválido com 422. Na
	// inserção da parada, o motivo vazio viraria erro interno.
	err := historico.GravarSemAviso(ctx, tx, m, historico.Alteracao{
		Remedio: p.Remedio, Item: p.Remedio, Tipo: historico.TipoRemedio, Motivo: p.Motivo,
		Antigo: situacao{}, Novo: situacao{ParadoEm: &paradoEm},
	})
	if err != nil {
		return err
	}
	q := repository.New(tx)
	n, err := q.ParadaInserir(ctx, repository.ParadaInserirParams{
		ID: p.ID, PacienteID: m.Paciente, RemedioID: p.Remedio, AutorID: m.Usuario, Motivo: p.Motivo, ParadoEm: agora,
	})
	if err != nil {
		return fmt.Errorf("gravar a parada: %w", err)
	}
	if n == 0 {
		return idEmUso()
	}
	_, err = q.ParadaEncerrarPrescricoes(ctx, repository.ParadaEncerrarPrescricoesParams{
		PacienteID: m.Paciente, RemedioID: p.Remedio, ParadaID: p.ID, Agora: agora, Hoje: agenda.Dia(agora, m.Fuso),
	})
	if err != nil {
		return fmt.Errorf("encerrar as prescrições: %w", err)
	}
	if err := reposicao.Avaliar(ctx, tx, m.Paciente, p.Remedio, agora); err != nil {
		return err
	}
	return aviso.Enfileirar(ctx, tx, aviso.Aviso{
		Paciente: m.Paciente, Tipo: push.TipoRemedioParado, Assunto: p.ID.String(), Para: aviso.Todos, Exceto: m.Usuario,
	})
}

func idEmUso() error { return conflito("id_em_uso") }
