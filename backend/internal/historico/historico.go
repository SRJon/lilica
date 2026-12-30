// Package historico grava e lista as alterações de remédio e de prescrição (RF-34).
package historico

import (
	"bytes"
	"context"
	"encoding/json"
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
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// Os tipos de item que têm histórico.
const (
	TipoRemedio    = "remedio"
	TipoPrescricao = "prescricao"
)

const (
	motivoCadastro = "cadastro"
	motivoMaximo   = 500
)

// ErrAlteracaoInvalida é erro de quem programa: tipo fora da lista, item vazio
// ou valor que não é objeto JSON. A conferência ocorre antes do banco.
var ErrAlteracaoInvalida = errors.New("historico: alteração inválida")

// Alteracao é o que mudou em um remédio ou em uma prescrição dele.
type Alteracao struct {
	Remedio, Item uuid.UUID
	Tipo, Motivo  string
	// Antigo e Novo viram objeto JSON, com os nomes de campo do contrato da API.
	// Antigo nulo é cadastro: Motivo vai vazio, e o histórico grava `cadastro`.
	Antigo, Novo any
}

// Gravar grava a alteração na transação de quem altera. Se voltar erro, a
// transação precisa ser desfeita: sem histórico, a alteração não entra.
// O remédio já precisa existir. A alteração da cuidadora avisa os responsáveis.
func Gravar(ctx context.Context, tx pgx.Tx, m acesso.Membro, a Alteracao) error {
	id, err := inserir(ctx, tx, m, a)
	if err != nil {
		return err
	}
	if m.Papel == "responsavel" {
		return nil
	}
	return aviso.Enfileirar(ctx, tx, aviso.Aviso{
		Paciente: m.Paciente, Tipo: push.TipoPrescricaoAlterada, Assunto: id.String(), Para: aviso.Responsaveis,
	})
}

// GravarSemAviso grava como Gravar, sem enfileirar `prescricao_alterada`. Serve ao
// fato que tem push próprio: quem chama enfileira o dele.
func GravarSemAviso(ctx context.Context, tx pgx.Tx, m acesso.Membro, a Alteracao) error {
	_, err := inserir(ctx, tx, m, a)
	return err
}

// inserir confere a alteração, grava a linha e devolve o id dela.
func inserir(ctx context.Context, tx pgx.Tx, m acesso.Membro, a Alteracao) (uuid.UUID, error) {
	if a.Tipo != TipoRemedio && a.Tipo != TipoPrescricao {
		return uuid.Nil, fmt.Errorf("%w: tipo %q", ErrAlteracaoInvalida, a.Tipo)
	}
	if a.Item == uuid.Nil {
		return uuid.Nil, fmt.Errorf("%w: item vazio", ErrAlteracaoInvalida)
	}
	antigo, err := objeto(a.Antigo)
	if err != nil {
		return uuid.Nil, err
	}
	novo, err := objeto(a.Novo)
	if err != nil {
		return uuid.Nil, err
	}
	if novo == nil {
		return uuid.Nil, fmt.Errorf("%w: valor novo nulo", ErrAlteracaoInvalida)
	}
	motivo := a.Motivo
	if antigo == nil {
		// Motivo sem valor antigo é troca que esqueceu o Antigo.
		if motivo != "" {
			return uuid.Nil, fmt.Errorf("%w: motivo sem valor antigo", ErrAlteracaoInvalida)
		}
		motivo = motivoCadastro
	}
	if !motivoValido(motivo) {
		return uuid.Nil, web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", "motivo")
	}
	id, err := repository.New(tx).HistoricoGravar(ctx, repository.HistoricoGravarParams{
		PacienteID: m.Paciente, RemedioID: a.Remedio, AutorID: m.Usuario,
		Motivo: motivo, ItemTipo: a.Tipo, ItemID: a.Item, ValorAntigo: antigo, ValorNovo: novo,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, naoEncontrado()
	}
	if err != nil {
		return uuid.Nil, fmt.Errorf("gravar o histórico: %w", err)
	}
	return id, nil
}

// objeto converte o valor em objeto JSON. Nulo, inclusive ponteiro nulo, volta nil.
func objeto(valor any) (json.RawMessage, error) {
	bruto, err := json.Marshal(valor)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrAlteracaoInvalida, err)
	}
	if bytes.Equal(bruto, []byte("null")) {
		return nil, nil
	}
	if bruto[0] != '{' {
		return nil, fmt.Errorf("%w: o valor não é objeto JSON", ErrAlteracaoInvalida)
	}
	return bruto, nil
}

// motivoValido segue o esquema `Motivo` do contrato e recusa o caractere nulo,
// que o PostgreSQL não grava.
func motivoValido(motivo string) bool {
	return strings.TrimSpace(motivo) != "" && utf8.RuneCountInString(motivo) <= motivoMaximo &&
		!strings.ContainsRune(motivo, 0)
}

// Rotas lista a rota do histórico de um remédio.
func Rotas(pool *pgxpool.Pool) []web.Rota {
	return []web.Rota{{
		Metodo: http.MethodGet, Padrao: "/api/pacientes/{paciente}/remedios/{remedio}/alteracoes",
		Papeis: []string{"responsavel", "cuidadora"}, Handler: getAlteracoes(pool),
	}}
}

type pessoa struct {
	ID   uuid.UUID `json:"id"`
	Nome string    `json:"nome"`
}

// alteracaoLida é o esquema `Alteracao` do contrato.
type alteracaoLida struct {
	ID          uuid.UUID       `json:"id"`
	Autor       pessoa          `json:"autor"`
	CriadaEm    time.Time       `json:"criada_em"`
	Motivo      string          `json:"motivo"`
	ItemTipo    string          `json:"item_tipo"`
	ItemID      uuid.UUID       `json:"item_id"`
	ValorAntigo json.RawMessage `json:"valor_antigo"`
	ValorNovo   json.RawMessage `json:"valor_novo"`
}

type listaDeAlteracoes struct {
	Itens []alteracaoLida `json:"itens"`
}

func getAlteracoes(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		remedio, err := uuid.Parse(r.PathValue("remedio"))
		if err != nil {
			return naoEncontrado()
		}
		ctx, paciente, consultas := r.Context(), acesso.Atual(r.Context()).Paciente, repository.New(pool)
		// O Proteger não sabe de quem é o remédio do caminho.
		existe, err := consultas.HistoricoRemedioExiste(ctx, repository.HistoricoRemedioExisteParams{
			PacienteID: paciente, RemedioID: remedio,
		})
		if err != nil {
			return fmt.Errorf("procurar o remédio: %w", err)
		}
		if !existe {
			return naoEncontrado()
		}
		linhas, err := consultas.HistoricoListar(ctx, repository.HistoricoListarParams{PacienteID: paciente, RemedioID: remedio})
		if err != nil {
			return fmt.Errorf("ler o histórico: %w", err)
		}
		lista := listaDeAlteracoes{Itens: make([]alteracaoLida, 0, len(linhas))}
		for _, l := range linhas {
			lista.Itens = append(lista.Itens, alteracaoLida{
				ID: l.ID, Autor: pessoa{ID: l.AutorID, Nome: l.AutorNome}, CriadaEm: l.CriadaEm.UTC(), Motivo: l.Motivo,
				ItemTipo: l.ItemTipo, ItemID: l.ItemID, ValorAntigo: l.ValorAntigo, ValorNovo: l.ValorNovo,
			})
		}
		return web.Responder(w, http.StatusOK, lista)
	}
}

func naoEncontrado() error { return web.Falha(http.StatusNotFound, "nao_encontrado", "") }
