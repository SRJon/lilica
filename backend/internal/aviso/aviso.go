// Package aviso guarda a fila de push e os aparelhos que recebem.
package aviso

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/repository"
)

// Publico diz quem recebe o aviso. Só membro ativo do paciente recebe.
type Publico string

const (
	Responsaveis Publico = "responsaveis"
	// PlantaoOuTodas é quem está de plantão, ou todas as cuidadoras sem plantão aberto.
	PlantaoOuTodas Publico = "plantao_ou_todas"
	Cuidadoras     Publico = "cuidadoras"
	// ResponsaveisEPlantao vale só para os responsáveis quando não há plantão aberto.
	ResponsaveisEPlantao Publico = "responsaveis_e_plantao"
	Todos                Publico = "todos"
)

func (p Publico) valido() bool {
	switch p {
	case Responsaveis, PlantaoOuTodas, Cuidadoras, ResponsaveisEPlantao, Todos:
		return true
	}
	return false
}

// Aviso é um fato que a equipe precisa saber.
type Aviso struct {
	Paciente uuid.UUID
	Tipo     push.Tipo
	// Assunto identifica o fato, por exemplo o id da reposição. O mesmo Assunto
	// com o mesmo Tipo avisa cada pessoa uma vez só. Nunca leva nome nem conteúdo.
	Assunto string
	Para    Publico
	// Exceto é quem causou o aviso. O valor vazio não exclui ninguém.
	Exceto uuid.UUID
}

// ErrAvisoInvalido é erro de quem programa: tipo ou público fora da lista, ou
// Assunto vazio. A conferência ocorre antes do banco e não aborta a transação.
var ErrAvisoInvalido = errors.New("aviso: aviso inválido")

// Enfileirar grava o aviso na transação do fato, com uma linha por pessoa.
// Repetir o mesmo aviso não cria outra linha.
func Enfileirar(ctx context.Context, tx pgx.Tx, a Aviso) error {
	if _, _, ok := push.TextoDe(a.Tipo); !ok {
		return fmt.Errorf("%w: tipo %q", ErrAvisoInvalido, a.Tipo)
	}
	if !a.Para.valido() {
		return fmt.Errorf("%w: público %q", ErrAvisoInvalido, a.Para)
	}
	if a.Assunto == "" {
		return fmt.Errorf("%w: assunto vazio", ErrAvisoInvalido)
	}
	err := repository.New(tx).EnfileirarAviso(ctx, repository.EnfileirarAvisoParams{
		PacienteID: a.Paciente,
		Tipo:       string(a.Tipo),
		Assunto:    a.Assunto,
		Exceto:     a.Exceto,
		Publico:    string(a.Para),
	})
	if err != nil {
		return fmt.Errorf("enfileirar o aviso: %w", err)
	}
	return nil
}
