// Package equipe lista, remove e reativa quem cuida do paciente (RF-13, RF-33).
package equipe

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/plantao"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	papelResponsavel = "responsavel"
	papelCuidadora   = "cuidadora"

	situacaoAtivo    = "ativo"
	situacaoRemovido = "removido"
)

// remover tira o acesso da pessoa neste paciente e preserva os registros dela.
// Repetir em quem já saiu não faz nada: encerrar as sessões de novo derrubaria
// quem segue em outra família.
func remover(ctx context.Context, tx pgx.Tx, autor acesso.Membro, usuario uuid.UUID) error {
	vinculo, err := travarVinculo(ctx, tx, autor, usuario)
	if err != nil {
		return err
	}
	if vinculo.Situacao == situacaoRemovido {
		return nil
	}
	if vinculo.Papel == papelResponsavel {
		temOutro, err := repository.New(tx).EquipeTemOutroResponsavel(ctx, repository.EquipeTemOutroResponsavelParams{
			PacienteID: autor.Paciente, UsuarioID: usuario,
		})
		if err != nil {
			return fmt.Errorf("procurar outro responsável: %w", err)
		}
		if !temOutro {
			return web.Falha(http.StatusConflict, "ultimo_responsavel", "")
		}
	}
	if err := alterarSituacao(ctx, tx, autor.Paciente, usuario, situacaoRemovido); err != nil {
		return err
	}
	if err := plantao.EncerrarDe(ctx, tx, autor.Paciente, usuario, time.Now()); err != nil {
		return err
	}
	if err := conta.EncerrarSessoes(ctx, tx, usuario); err != nil {
		return fmt.Errorf("encerrar as sessões: %w", err)
	}
	return nil
}

// reativar devolve o acesso com o papel de antes. A conta e a senha não mudam.
func reativar(ctx context.Context, tx pgx.Tx, autor acesso.Membro, usuario uuid.UUID) error {
	if _, err := travarVinculo(ctx, tx, autor, usuario); err != nil {
		return err
	}
	return alterarSituacao(ctx, tx, autor.Paciente, usuario, situacaoAtivo)
}

// travarVinculo põe em série as alterações da equipe e lê o vínculo da pessoa.
// Pessoa que nunca foi desta equipe dá 404, igual a id inexistente.
func travarVinculo(ctx context.Context, tx pgx.Tx, autor acesso.Membro, usuario uuid.UUID) (repository.EquipeVinculoRow, error) {
	q := repository.New(tx)
	var vazio repository.EquipeVinculoRow
	if err := q.EquipeTravarPaciente(ctx, autor.Paciente); err != nil {
		return vazio, fmt.Errorf("travar o paciente: %w", err)
	}
	// O Proteger leu o vínculo do autor antes da trava, e uma remoção pode ter terminado.
	_, err := q.VinculoAtivo(ctx, repository.VinculoAtivoParams{PacienteID: autor.Paciente, UsuarioID: autor.Usuario})
	if errors.Is(err, pgx.ErrNoRows) {
		return vazio, naoEncontrado()
	}
	if err != nil {
		return vazio, fmt.Errorf("reler o vínculo do autor: %w", err)
	}
	vinculo, err := q.EquipeVinculo(ctx, repository.EquipeVinculoParams{PacienteID: autor.Paciente, UsuarioID: usuario})
	if errors.Is(err, pgx.ErrNoRows) {
		return vazio, naoEncontrado()
	}
	if err != nil {
		return vazio, fmt.Errorf("ler o vínculo: %w", err)
	}
	return vinculo, nil
}

func alterarSituacao(ctx context.Context, tx pgx.Tx, paciente, usuario uuid.UUID, situacao string) error {
	err := repository.New(tx).EquipeAlterarSituacao(ctx, repository.EquipeAlterarSituacaoParams{
		PacienteID: paciente, UsuarioID: usuario, Situacao: situacao,
	})
	if err != nil {
		return fmt.Errorf("alterar o vínculo: %w", err)
	}
	return nil
}

func naoEncontrado() error { return web.Falha(http.StatusNotFound, "nao_encontrado", "") }
