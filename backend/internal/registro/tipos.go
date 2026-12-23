// Package registro grava os outros tipos de cuidado (RF-03 e RF-23). A dose
// nasce só pelo pacote de doses.
package registro

import (
	"bytes"
	"encoding/json"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/SRJon/lilica/backend/internal/web"
)

// Entrada é o envio de um registro. O autor não vem no corpo: sai da sessão.
// O envelope é lido com web.LerJSON.
type Entrada struct {
	ID         uuid.UUID       `json:"id"`
	Tipo       string          `json:"tipo"`
	OcorridoEm time.Time       `json:"ocorrido_em"`
	Dados      json.RawMessage `json:"dados"`
	Texto      string          `json:"texto"`
	Importante bool            `json:"importante"`
}

// campoInvalido devolve o 422 com o nome do campo, nunca com o valor.
func campoInvalido(campo string) error {
	return web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", campo)
}

type regra func(json.RawMessage) error

var regras = map[string]regra{
	"refeicao":    validarRefeicao,
	"diario":      validarDiario,
	"liquido":     validarLiquido,
	"sinal_vital": validarSinalVital,
	"higiene":     validarOpcao("banho", "banho_no_leito", "troca_de_fralda", "dentes"),
	"evacuacao":   validarOpcao("normal", "mole", "dura", "nao_evacuou"),
	"sono":        validarOpcao("bem", "acordou", "mal", "cochilo"),
	"ocorrencia":  validarOcorrencia,
}

// padraoQuantidade é o decimal do contrato, sem o zero absoluto (ver quantidadePositiva).
var padraoQuantidade = regexp.MustCompile(`^[0-9]{1,9}(\.[0-9]{1,3})?$`)

// Validar confere o tipo e a forma de `dados`. Erro leva só o nome do campo.
func Validar(tipo string, dados json.RawMessage) error {
	r, ok := regras[tipo]
	if !ok {
		return campoInvalido("tipo")
	}
	return r(dados)
}

// decodificar lê `dados` com as regras do web.LerJSON: chave desconhecida, caixa
// trocada e tipo errado voltam 422 com o nome da chave. Ausente, `null`, fora de
// objeto ou com lixo depois volta com o nome `dados`.
func decodificar(dados json.RawMessage, alvo any) error {
	n := bytes.TrimSpace(dados)
	if len(n) == 0 || n[0] != '{' || !json.Valid(n) {
		return campoInvalido("dados")
	}
	if err := web.LerObjeto(n, alvo); err != nil {
		return err
	}
	return semNulo(n)
}

// semNulo recusa `null` em qualquer chave de `dados`, em todo tipo. Volta o nome
// da primeira chave, em ordem alfabética, que trouxe `null`.
func semNulo(dados []byte) error {
	var mapa map[string]json.RawMessage
	if err := json.Unmarshal(dados, &mapa); err != nil {
		return campoInvalido("dados")
	}
	for _, chave := range slices.Sorted(maps.Keys(mapa)) {
		if string(bytes.TrimSpace(mapa[chave])) == "null" {
			return campoInvalido(chave)
		}
	}
	return nil
}

// enumerado confere se o campo existe e está na lista fechada.
func enumerado(campo string, valor *string, aceitos ...string) error {
	if valor == nil || !slices.Contains(aceitos, *valor) {
		return campoInvalido(campo)
	}
	return nil
}

// quantidadePositiva aceita o decimal exato do contrato, maior que zero.
func quantidadePositiva(s string) bool {
	return padraoQuantidade.MatchString(s) && strings.Trim(s, "0.") != ""
}

func validarRefeicao(dados json.RawMessage) error {
	var v struct {
		Refeicao *string `json:"refeicao"`
		Comeu    *string `json:"comeu"`
	}
	if err := decodificar(dados, &v); err != nil {
		return err
	}
	if err := enumerado("refeicao", v.Refeicao, "cafe", "lanche_manha", "almoco", "lanche_tarde", "jantar", "ceia"); err != nil {
		return err
	}
	return enumerado("comeu", v.Comeu, "tudo", "metade", "pouco", "nada")
}

func validarDiario(dados json.RawMessage) error {
	var v struct {
		ComoPassou *string `json:"como_passou"`
	}
	if err := decodificar(dados, &v); err != nil {
		return err
	}
	return enumerado("como_passou", v.ComoPassou, "bem", "normal", "mal")
}

func validarLiquido(dados json.RawMessage) error {
	var v struct {
		Ml *int `json:"ml"`
	}
	if err := decodificar(dados, &v); err != nil {
		return err
	}
	if v.Ml == nil || *v.Ml < 1 || *v.Ml > 5000 {
		return campoInvalido("ml")
	}
	return nil
}

// validarSinalVital: pressão leva sistólica e diastólica; as outras medidas levam valor.
func validarSinalVital(dados json.RawMessage) error {
	var v struct {
		Medida     *string `json:"medida"`
		Valor      *string `json:"valor"`
		Sistolica  *int    `json:"sistolica"`
		Diastolica *int    `json:"diastolica"`
	}
	if err := decodificar(dados, &v); err != nil {
		return err
	}
	if err := enumerado("medida", v.Medida, "pressao", "glicemia", "temperatura", "saturacao", "peso"); err != nil {
		return err
	}
	if *v.Medida == "pressao" {
		if v.Sistolica == nil || *v.Sistolica < 1 || *v.Sistolica > 400 {
			return campoInvalido("sistolica")
		}
		if v.Diastolica == nil || *v.Diastolica < 1 || *v.Diastolica > 400 {
			return campoInvalido("diastolica")
		}
		if v.Valor != nil {
			return campoInvalido("valor")
		}
		return nil
	}
	if v.Sistolica != nil {
		return campoInvalido("sistolica")
	}
	if v.Diastolica != nil {
		return campoInvalido("diastolica")
	}
	if v.Valor == nil || !quantidadePositiva(*v.Valor) {
		return campoInvalido("valor")
	}
	return nil
}

// validarOpcao vale para higiene, evacuação e sono: cada tipo tem a sua lista.
func validarOpcao(aceitos ...string) regra {
	return func(dados json.RawMessage) error {
		var v struct {
			Opcao *string `json:"opcao"`
		}
		if err := decodificar(dados, &v); err != nil {
			return err
		}
		return enumerado("opcao", v.Opcao, aceitos...)
	}
}

func validarOcorrencia(dados json.RawMessage) error {
	var v struct {
		Ocorrencia *string `json:"ocorrencia"`
	}
	if err := decodificar(dados, &v); err != nil {
		return err
	}
	return enumerado("ocorrencia", v.Ocorrencia, "queda", "vomito", "dor", "febre", "outra")
}
