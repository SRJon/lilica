package registro

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/reposicao"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	maxMotivo = 500
	tipoDose  = "dose"
)

// Anular marca o registro como anulado e preserva o original (RF-04). O
// responsável anula qualquer um, e os outros só o próprio. A dose devolve ao
// estoque o que baixou (RF-06).
func Anular(ctx context.Context, pool *pgxpool.Pool, m acesso.Membro, registro uuid.UUID, motivo string, agora time.Time) error {
	if strings.TrimSpace(motivo) == "" || utf8.RuneCountInString(motivo) > maxMotivo || strings.ContainsRune(motivo, 0) {
		return campoInvalido("motivo")
	}
	return banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error {
		r, err := lerParaAnular(ctx, tx, m, registro)
		if err != nil {
			return err
		}
		if r.Tipo == tipoDose {
			return anularDose(ctx, tx, m, r, motivo, agora)
		}
		return marcarAnulado(ctx, tx, m, r.ID, motivo, agora)
	})
}

// lerParaAnular confere o paciente e a permissão. O que ela confere nunca muda,
// então a leitura vem antes da trava.
func lerParaAnular(ctx context.Context, tx pgx.Tx, m acesso.Membro, id uuid.UUID) (repository.Registro, error) {
	r, err := repository.New(tx).RegistroPorId(ctx, id)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return repository.Registro{}, fmt.Errorf("ler o registro a anular: %w", err)
	}
	if err != nil || r.PacienteID != m.Paciente {
		return repository.Registro{}, web.Falha(http.StatusNotFound, "nao_encontrado", "")
	}
	if m.Papel != "responsavel" && r.AutorID != m.Usuario {
		return repository.Registro{}, web.Falha(http.StatusForbidden, "papel_insuficiente", "")
	}
	return r, nil
}

// anularDose trava o remédio antes de tudo, como o registro da dose. O conflito
// só é lido depois da trava: outro relato pode ter chegado durante a espera.
func anularDose(ctx context.Context, tx pgx.Tx, m acesso.Membro, r repository.Registro, motivo string, agora time.Time) error {
	remedio := *r.RemedioID // o banco exige o remédio na dose
	if _, err := estoque.Travar(ctx, tx, m.Paciente, remedio); err != nil {
		return err
	}
	if err := marcarAnulado(ctx, tx, m, r.ID, motivo, agora); err != nil {
		return err
	}
	q := repository.New(tx)
	aberto, err := q.RegistroDadaEmConflito(ctx, repository.RegistroDadaEmConflitoParams{
		PacienteID: m.Paciente, RemedioID: remedio, ID: r.ID,
	})
	if err != nil {
		return fmt.Errorf("procurar o conflito da dose: %w", err)
	}
	if aberto {
		return web.Falha(http.StatusConflict, "conflito_aberto", "")
	}
	err = q.RegistroEncerrarConflitos(ctx, repository.RegistroEncerrarConflitosParams{
		ID: r.ID, AutorID: m.Usuario, Agora: agora, PacienteID: m.Paciente, RemedioID: remedio,
	})
	if err != nil {
		return fmt.Errorf("encerrar o conflito da dose: %w", err)
	}
	if err := estoque.Devolver(ctx, tx, r.ID, m.Usuario); err != nil {
		return err
	}
	return reposicao.Avaliar(ctx, tx, m.Paciente, remedio, agora)
}

func marcarAnulado(ctx context.Context, tx pgx.Tx, m acesso.Membro, id uuid.UUID, motivo string, agora time.Time) error {
	n, err := repository.New(tx).RegistroAnular(ctx, repository.RegistroAnularParams{
		Agora: agora, AutorID: m.Usuario, Motivo: motivo, ID: id, PacienteID: m.Paciente,
	})
	if err != nil {
		return fmt.Errorf("anular o registro: %w", err)
	}
	if n == 0 {
		return web.Falha(http.StatusConflict, "registro_ja_anulado", "")
	}
	return nil
}
