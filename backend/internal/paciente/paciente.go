// Package paciente lê e altera os dados da pessoa cuidada: nome, nascimento,
// alergias, fuso e hora do resumo.
package paciente

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
	_ "time/tzdata" // o fuso precisa existir mesmo sem o zoneinfo do sistema
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	nomeMaximo     = 200
	alergiasMaximo = 2000
	fusoMaximo     = 100
	formatoData    = "2006-01-02"
)

// horarioValido é o `HH:MM` do contrato da API.
var horarioValido = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)

type rotas struct{ pool *pgxpool.Pool }

// Rotas devolve GET e PUT de /api/pacientes/{paciente}. A leitura vale para
// responsável e cuidadora; a alteração, só para o responsável.
func Rotas(pool *pgxpool.Pool) []web.Rota {
	r := rotas{pool: pool}
	return []web.Rota{
		{Metodo: http.MethodGet, Padrao: "/api/pacientes/{paciente}", Papeis: []string{"responsavel", "cuidadora"}, Handler: r.ler},
		{Metodo: http.MethodPut, Padrao: "/api/pacientes/{paciente}", Papeis: []string{"responsavel"}, Handler: r.alterar},
	}
}

// dados é a resposta: o formato DadosDoPaciente.
type dados struct {
	ID         uuid.UUID `json:"id"`
	Nome       string    `json:"nome"`
	Nascimento *string   `json:"nascimento"`
	Alergias   string    `json:"alergias"`
	Fuso       string    `json:"fuso"`
	HoraResumo string    `json:"hora_resumo"`
}

// dataOpcional guarda se o campo veio no corpo, porque `nascimento` é obrigatório
// mas aceita null. Sem isso, a chave ausente passaria como null.
type dataOpcional struct {
	informada bool
	valor     *string
}

func (d *dataOpcional) UnmarshalJSON(b []byte) error {
	d.informada = true
	if string(b) == "null" {
		return nil
	}
	return json.Unmarshal(b, &d.valor)
}

// entradaPaciente é o corpo do PUT. Ponteiro em texto obrigatório marca o null
// e a ausência, que `web.LerJSON` deixaria passar como vazio.
type entradaPaciente struct {
	Nome       *string      `json:"nome"`
	Nascimento dataOpcional `json:"nascimento"`
	Alergias   *string      `json:"alergias"`
	Fuso       *string      `json:"fuso"`
	HoraResumo *string      `json:"hora_resumo"`
}

func (rt rotas) ler(w http.ResponseWriter, r *http.Request) error {
	id := acesso.Atual(r.Context()).Paciente
	linha, err := repository.New(rt.pool).PacienteLer(r.Context(), id)
	if errors.Is(err, pgx.ErrNoRows) {
		return naoEncontrado()
	}
	if err != nil {
		return fmt.Errorf("ler o paciente: %w", err)
	}
	return web.Responder(w, http.StatusOK, dadosDe(linha.ID, linha.Nome, linha.Nascimento, linha.Alergias, linha.Fuso, linha.HoraResumo))
}

func (rt rotas) alterar(w http.ResponseWriter, r *http.Request) error {
	var entrada entradaPaciente
	if err := web.LerJSON(r, &entrada); err != nil {
		return err
	}
	params, err := entrada.validar()
	if err != nil {
		return err
	}
	params.PacienteID = acesso.Atual(r.Context()).Paciente
	linha, err := repository.New(rt.pool).PacienteAlterar(r.Context(), params)
	if errors.Is(err, pgx.ErrNoRows) {
		return naoEncontrado()
	}
	if err != nil {
		return fmt.Errorf("alterar o paciente: %w", err)
	}
	return web.Responder(w, http.StatusOK, dadosDe(linha.ID, linha.Nome, linha.Nascimento, linha.Alergias, linha.Fuso, linha.HoraResumo))
}

// validar confere o contrato do PUT: obrigatoriedade, tamanho, data, horário e
// fuso. O erro traz só o nome do campo.
func (e entradaPaciente) validar() (repository.PacienteAlterarParams, error) {
	var p repository.PacienteAlterarParams
	if e.Nome == nil || strings.TrimSpace(*e.Nome) == "" || !textoCabe(*e.Nome, nomeMaximo) {
		return p, entradaInvalida("nome")
	}
	if e.Alergias == nil || !textoCabe(*e.Alergias, alergiasMaximo) {
		return p, entradaInvalida("alergias")
	}
	if e.Fuso == nil || !fusoValido(*e.Fuso) {
		return p, entradaInvalida("fuso")
	}
	if e.HoraResumo == nil || !horarioValido.MatchString(*e.HoraResumo) {
		return p, entradaInvalida("hora_resumo")
	}
	if !e.Nascimento.informada {
		return p, entradaInvalida("nascimento")
	}
	p.Nome = *e.Nome
	p.Alergias = *e.Alergias
	p.Fuso = *e.Fuso
	p.HoraResumo = *e.HoraResumo
	if e.Nascimento.valor != nil {
		nascimento, err := nascimentoDe(*e.Nascimento.valor)
		if err != nil {
			return p, entradaInvalida("nascimento")
		}
		p.Nascimento = &nascimento
	}
	return p, nil
}

// textoCabe conta caracteres, como o contrato, e recusa o caractere nulo, que o
// PostgreSQL não grava.
func textoCabe(s string, maximo int) bool {
	return utf8.RuneCountInString(s) <= maximo && !strings.ContainsRune(s, 0)
}

// fusoValido aceita só nomes da lista IANA. Vazio e `Local` entram no
// time.LoadLocation sem erro, e gravados derrubariam toda rota do paciente.
func fusoValido(f string) bool {
	if f == "" || f == "Local" || utf8.RuneCountInString(f) > fusoMaximo || strings.ContainsRune(f, 0) {
		return false
	}
	_, err := time.LoadLocation(f)
	return err == nil
}

// nascimentoDe lê a data AAAA-MM-DD. O ano zero não existe no PostgreSQL.
func nascimentoDe(texto string) (time.Time, error) {
	t, err := time.Parse(formatoData, texto)
	if err != nil {
		return time.Time{}, err
	}
	if t.Year() < 1 {
		return time.Time{}, errors.New("ano zero")
	}
	return t, nil
}

func dadosDe(id uuid.UUID, nome string, nascimento *time.Time, alergias, fuso, hora string) dados {
	d := dados{ID: id, Nome: nome, Alergias: alergias, Fuso: fuso, HoraResumo: hora}
	if nascimento != nil {
		texto := nascimento.Format(formatoData)
		d.Nascimento = &texto
	}
	return d
}

func entradaInvalida(campo string) error {
	return web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", campo)
}

func naoEncontrado() error { return web.Falha(http.StatusNotFound, "nao_encontrado", "") }
