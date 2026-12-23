// Package plantao diz quem está de plantão e troca o turno (RF-11).
package plantao

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/relato"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// Pessoa é a autoria como o contrato mostra.
type Pessoa = relato.Pessoa

// Plantao é um turno de uma cuidadora. Fim nulo é plantão aberto.
type Plantao struct {
	ID        uuid.UUID  `json:"id"`
	Cuidadora Pessoa     `json:"cuidadora"`
	Inicio    time.Time  `json:"inicio"`
	Fim       *time.Time `json:"fim"`
}

// Atual devolve o plantão aberto, ou nil. Com 24 horas ele conta como
// encerrado, mesmo antes de o Vencer gravar o fim.
func Atual(ctx context.Context, tx pgx.Tx, paciente uuid.UUID, agora time.Time) (*Plantao, error) {
	linha, err := repository.New(tx).PlantaoAberto(ctx, repository.PlantaoAbertoParams{PacienteID: paciente, Agora: agora})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("ler o plantão aberto: %w", err)
	}
	return montar(linha.Plantao, linha.CuidadoraNome), nil
}

// Vencer grava o fim dos plantões com 24 horas, de todos os pacientes, e
// devolve quantos terminaram.
func Vencer(ctx context.Context, tx pgx.Tx, agora time.Time) (int, error) {
	n, err := repository.New(tx).PlantaoVencer(ctx, agora)
	if err != nil {
		return 0, fmt.Errorf("vencer os plantões: %w", err)
	}
	return int(n), nil
}

// EncerrarDe termina o plantão aberto da cuidadora neste paciente. Sem plantão
// dela, não altera nada. Na remoção, chame na mesma transação que altera o
// vínculo: a trava do paciente impede um plantão novo no meio.
func EncerrarDe(ctx context.Context, tx pgx.Tx, paciente, cuidadora uuid.UUID, agora time.Time) error {
	if err := travar(ctx, tx, paciente); err != nil {
		return err
	}
	return encerrar(ctx, tx, paciente, &cuidadora, agora)
}

// assumir abre o plantão de quem está na sessão e encerra o anterior no mesmo
// instante. Quem já está de plantão recebe o atual, com `novo` falso.
func assumir(ctx context.Context, tx pgx.Tx, m acesso.Membro) (atual *Plantao, novo bool, err error) {
	if err := travar(ctx, tx, m.Paciente); err != nil {
		return nil, false, err
	}
	q := repository.New(tx)
	// O Proteger leu o vínculo antes da trava, e uma remoção pode ter terminado.
	_, err = q.VinculoAtivo(ctx, repository.VinculoAtivoParams{PacienteID: m.Paciente, UsuarioID: m.Usuario})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, web.Falha(http.StatusNotFound, "nao_encontrado", "")
	}
	if err != nil {
		return nil, false, fmt.Errorf("reler o vínculo: %w", err)
	}

	// O relógio é lido depois da trava: quem esperou começa depois de quem passou.
	// O PostgreSQL guarda microssegundos.
	agora := time.Now().Truncate(time.Microsecond)
	atual, err = Atual(ctx, tx, m.Paciente, agora)
	if err != nil {
		return nil, false, err
	}
	if atual != nil {
		if atual.Cuidadora.ID == m.Usuario {
			return atual, false, nil
		}
		// Relógio que voltou não pode pôr o fim do anterior antes do início dele.
		if atual.Inicio.After(agora) {
			agora = atual.Inicio
		}
	}
	if err := encerrar(ctx, tx, m.Paciente, nil, agora); err != nil {
		return nil, false, err
	}
	err = q.PlantaoAbrir(ctx, repository.PlantaoAbrirParams{
		PacienteID: m.Paciente, CuidadoraID: m.Usuario, Inicio: agora,
	})
	if err != nil {
		return nil, false, fmt.Errorf("abrir o plantão: %w", err)
	}
	atual, err = Atual(ctx, tx, m.Paciente, agora)
	return atual, true, err
}

// anterior devolve o último plantão antes do atual, ou nil.
func anterior(ctx context.Context, tx pgx.Tx, paciente, atual uuid.UUID) (*Plantao, error) {
	linha, err := repository.New(tx).PlantaoAnterior(ctx, repository.PlantaoAnteriorParams{PacienteID: paciente, Atual: atual})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("ler o plantão anterior: %w", err)
	}
	return montar(linha.Plantao, linha.CuidadoraNome), nil
}

// travar põe em série as trocas de plantão do paciente.
func travar(ctx context.Context, tx pgx.Tx, paciente uuid.UUID) error {
	if err := repository.New(tx).PlantaoTravarPaciente(ctx, paciente); err != nil {
		return fmt.Errorf("travar o paciente: %w", err)
	}
	return nil
}

// encerrar termina o plantão aberto do paciente. Com `cuidadora`, só o dela.
func encerrar(ctx context.Context, tx pgx.Tx, paciente uuid.UUID, cuidadora *uuid.UUID, agora time.Time) error {
	err := repository.New(tx).PlantaoEncerrar(ctx, repository.PlantaoEncerrarParams{
		PacienteID: paciente, CuidadoraID: cuidadora, Agora: agora,
	})
	if err != nil {
		return fmt.Errorf("encerrar o plantão: %w", err)
	}
	return nil
}

func montar(p repository.Plantao, cuidadora string) *Plantao {
	return &Plantao{
		ID:        p.ID,
		Cuidadora: Pessoa{ID: p.CuidadoraID, Nome: cuidadora},
		Inicio:    p.Inicio.UTC(),
		Fim:       emUTC(p.Fim),
	}
}

func emUTC(instante *time.Time) *time.Time {
	if instante == nil {
		return nil
	}
	utc := instante.UTC()
	return &utc
}
