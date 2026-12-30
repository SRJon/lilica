package remedio

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/parada"
	"github.com/SRJon/lilica/backend/internal/repository"
)

// resumoDaParada é o esquema `ResumoDaParada` do contrato.
type resumoDaParada struct {
	ID          uuid.UUID `json:"id"`
	Autor       pessoa    `json:"autor"`
	ParadoEm    time.Time `json:"parado_em"`
	Motivo      string    `json:"motivo"`
	DesfazerAte time.Time `json:"desfazer_ate"`
}

// paradaDaFicha é o esquema `Parada` do contrato.
type paradaDaFicha struct {
	resumoDaParada
	// Prescricoes são as que a parada encerrou, e que o desfazer reabre.
	Prescricoes []prescricao `json:"prescricoes"`
}

// remedioParado é o esquema `RemedioParado` do contrato.
type remedioParado struct {
	ID     uuid.UUID      `json:"id"`
	Nome   string         `json:"nome"`
	Parada resumoDaParada `json:"parada"`
}

// novaParada é o esquema `NovaParada` do contrato. O motivo é do historico.
type novaParada struct {
	ID     uuid.UUID `json:"id"`
	Motivo string    `json:"motivo"`
}

// desfazerParada é o esquema `DesfazerParada` do contrato.
type desfazerParada struct {
	ConfirmaNome bool `json:"confirma_nome"`
}

func resumir(p repository.Parada, autor string) resumoDaParada {
	return resumoDaParada{
		ID: p.ID, Autor: pessoa{ID: p.AutorID, Nome: autor}, ParadoEm: p.ParadoEm.UTC(), Motivo: p.Motivo,
		DesfazerAte: p.ParadoEm.Add(parada.PrazoParaDesfazer).UTC(),
	}
}

// listarParados vai da parada mais nova para a mais antiga.
func listarParados(ctx context.Context, tx pgx.Tx, m acesso.Membro) ([]remedioParado, error) {
	linhas, err := repository.New(tx).ParadasAbertas(ctx, m.Paciente)
	if err != nil {
		return nil, fmt.Errorf("listar os remédios parados: %w", err)
	}
	parados := make([]remedioParado, 0, len(linhas))
	for _, l := range linhas {
		parados = append(parados, remedioParado{ID: l.Parada.RemedioID, Nome: l.RemedioNome, Parada: resumir(l.Parada, l.AutorNome)})
	}
	return parados, nil
}

// lerParada devolve nulo para o remédio em uso.
func lerParada(ctx context.Context, tx pgx.Tx, m acesso.Membro, remedio uuid.UUID) (*paradaDaFicha, error) {
	aberta, err := parada.Aberta(ctx, tx, m.Paciente, remedio)
	if err != nil || aberta == nil {
		return nil, err
	}
	linhas, err := repository.New(tx).ParadaPrescricoes(ctx, repository.ParadaPrescricoesParams{
		PacienteID: m.Paciente, RemedioID: remedio, ParadaID: aberta.Parada.ID,
	})
	if err != nil {
		return nil, fmt.Errorf("ler as prescrições da parada: %w", err)
	}
	p := &paradaDaFicha{resumoDaParada: resumir(aberta.Parada, aberta.AutorNome), Prescricoes: make([]prescricao, 0, len(linhas))}
	for _, l := range linhas {
		p.Prescricoes = append(p.Prescricoes, prescricaoDe(repository.RemedioPrescricoesRow(l)))
	}
	return p, nil
}

// parar devolve `nova` falso quando nada foi gravado: o pedido é repetido, ou o remédio já
// estava parado.
func parar(ctx context.Context, tx pgx.Tx, m acesso.Membro, p parada.Pedido) (r repository.Remedio, nova bool, err error) {
	if nova, err = parada.Parar(ctx, tx, m, p, time.Now); err != nil {
		return r, false, err
	}
	r, err = ler(ctx, tx, m, p.Remedio)
	return r, nova, err
}

// desfazer passa o relógio, e não a hora do pedido: o prazo conta depois da trava.
func desfazer(ctx context.Context, tx pgx.Tx, m acesso.Membro, remedio, id uuid.UUID, confirmaNome bool) (repository.Remedio, error) {
	if err := parada.Desfazer(ctx, tx, m, remedio, id, confirmaNome, time.Now); err != nil {
		return repository.Remedio{}, err
	}
	return ler(ctx, tx, m, remedio)
}
