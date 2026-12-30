// Package dados exporta e apaga tudo que a API guarda de um paciente (RF-14).
package dados

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const papelResponsavel = "responsavel"

type tabela struct {
	nome     string
	exportar func(*repository.Queries, context.Context, uuid.UUID) ([]json.RawMessage, error)
	apagar   func(*repository.Queries, context.Context, uuid.UUID) error
}

// tabelas está na ordem de exclusão: quem aponta sai antes de quem é apontado.
// O banco não tem cascata. Tabela nova com `paciente_id` entra aqui, e o
// TestTabelaNova cobra.
var tabelas = []tabela{
	{"movimentos_estoque", (*repository.Queries).DadosExportarMovimentos, (*repository.Queries).DadosApagarMovimentos},
	{"registros", (*repository.Queries).DadosExportarRegistros, (*repository.Queries).DadosApagarRegistros},
	{"embalagens_abertas", (*repository.Queries).DadosExportarEmbalagens, (*repository.Queries).DadosApagarEmbalagens},
	{"alteracoes", (*repository.Queries).DadosExportarAlteracoes, (*repository.Queries).DadosApagarAlteracoes},
	{"reposicoes", (*repository.Queries).DadosExportarReposicoes, (*repository.Queries).DadosApagarReposicoes},
	{"plantoes", (*repository.Queries).DadosExportarPlantoes, (*repository.Queries).DadosApagarPlantoes},
	{"notificacoes", (*repository.Queries).DadosExportarNotificacoes, (*repository.Queries).DadosApagarNotificacoes},
	{"convites", (*repository.Queries).DadosExportarConvites, (*repository.Queries).DadosApagarConvites},
	{"prescricoes", (*repository.Queries).DadosExportarPrescricoes, (*repository.Queries).DadosApagarPrescricoes},
	{"paradas", (*repository.Queries).DadosExportarParadas, (*repository.Queries).DadosApagarParadas},
	{"remedios", (*repository.Queries).DadosExportarRemedios, (*repository.Queries).DadosApagarRemedios},
	{"membros", (*repository.Queries).DadosExportarMembros, (*repository.Queries).DadosApagarMembros},
	{"pacientes", (*repository.Queries).DadosExportarPaciente, (*repository.Queries).DadosApagarPaciente},
}

type servico struct {
	pool   *pgxpool.Pool
	contas *conta.Servico
}

// Rotas lista as rotas dos dados do paciente, só para o responsável.
func Rotas(pool *pgxpool.Pool, contas *conta.Servico) []web.Rota {
	s := servico{pool: pool, contas: contas}
	responsavel := []string{papelResponsavel}
	return []web.Rota{
		{Metodo: http.MethodGet, Padrao: "/api/pacientes/{paciente}/exportacao", Papeis: responsavel, Handler: s.getExportacao},
		{Metodo: http.MethodPost, Padrao: "/api/pacientes/{paciente}/apagar", Papeis: responsavel, Handler: s.postApagar},
	}
}

type exportacao struct {
	GeradoEm time.Time                    `json:"gerado_em"`
	Tabelas  map[string][]json.RawMessage `json:"tabelas"`
}

func (s servico) getExportacao(w http.ResponseWriter, r *http.Request) error {
	membro := acesso.Atual(r.Context())
	agora := time.Now()
	arquivo := exportacao{GeradoEm: agora.UTC(), Tabelas: make(map[string][]json.RawMessage, len(tabelas))}

	// Uma foto só do banco: sem ela, uma dose gravada no meio sairia sem a baixa.
	foto := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	err := pgx.BeginTxFunc(r.Context(), s.pool, foto, func(tx pgx.Tx) error {
		q := repository.New(tx)
		if err := q.DadosUsarUTC(r.Context()); err != nil {
			return fmt.Errorf("fixar o fuso da exportação: %w", err)
		}
		for _, tb := range tabelas {
			linhas, err := tb.exportar(q, r.Context(), membro.Paciente)
			if err != nil {
				return fmt.Errorf("exportar %s: %w", tb.nome, err)
			}
			arquivo.Tabelas[tb.nome] = linhas
		}
		return nil
	})
	if err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Disposition",
		`attachment; filename="lilica-`+agora.In(membro.Fuso).Format(time.DateOnly)+`.json"`)
	return web.Responder(w, http.StatusOK, arquivo)
}

type pedidoParaApagar struct {
	Senha string `json:"senha"`
	Nome  string `json:"nome"`
}

func (s servico) postApagar(w http.ResponseWriter, r *http.Request) error {
	var pedido pedidoParaApagar
	if err := web.LerJSON(r, &pedido); err != nil {
		return err
	}
	if err := s.contas.ConferirSenha(r, pedido.Senha); err != nil {
		return err
	}
	if err := s.apagar(r.Context(), acesso.Atual(r.Context()), pedido.Nome); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

// apagar remove tudo do paciente numa transação só, se o nome confere.
func (s servico) apagar(ctx context.Context, autor acesso.Membro, nomeDigitado string) error {
	paciente := autor.Paciente
	return banco.EmTransacao(ctx, s.pool, func(tx pgx.Tx) error {
		q := repository.New(tx)
		if err := q.DadosTravarRemedios(ctx, paciente); err != nil {
			return fmt.Errorf("travar os remédios: %w", err)
		}
		nome, err := q.DadosTravarPaciente(ctx, paciente)
		if errors.Is(err, pgx.ErrNoRows) {
			// Outro pedido apagou enquanto este esperava a trava.
			return naoEncontrado()
		}
		if err != nil {
			return fmt.Errorf("travar o paciente: %w", err)
		}
		if err := conferirResponsavel(ctx, q, autor); err != nil {
			return err
		}
		if strings.TrimSpace(nomeDigitado) != strings.TrimSpace(nome) {
			return web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", "nome")
		}
		if err := q.DadosLiberarExclusao(ctx, paciente); err != nil {
			return fmt.Errorf("liberar a exclusão: %w", err)
		}
		for _, tb := range tabelas {
			if err := tb.apagar(q, ctx, paciente); err != nil {
				return fmt.Errorf("apagar %s: %w", tb.nome, err)
			}
		}
		return nil
	})
}

// conferirResponsavel relê o vínculo depois da trava do paciente. O Proteger leu
// antes dela, e uma remoção pode ter terminado durante a espera.
func conferirResponsavel(ctx context.Context, q *repository.Queries, autor acesso.Membro) error {
	vinculo, err := q.VinculoAtivo(ctx, repository.VinculoAtivoParams{PacienteID: autor.Paciente, UsuarioID: autor.Usuario})
	if errors.Is(err, pgx.ErrNoRows) {
		return naoEncontrado()
	}
	if err != nil {
		return fmt.Errorf("reler o vínculo do autor: %w", err)
	}
	if vinculo.Papel != papelResponsavel {
		return web.Falha(http.StatusForbidden, "papel_insuficiente", "")
	}
	return nil
}

func naoEncontrado() error { return web.Falha(http.StatusNotFound, "nao_encontrado", "") }
