package web

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/shopspring/decimal"
)

// limiteCorpo é o tamanho máximo do corpo de entrada: 64 KB.
const limiteCorpo = 64 << 10

var tipoDecimal = reflect.TypeOf(decimal.Decimal{})

// formatoDecimal é o que cabe em `numeric(12,3)`. O banco arredondaria a quarta
// casa em silêncio, e um expoente enorme custaria memória.
var formatoDecimal = regexp.MustCompile(`^"-?[0-9]{1,9}([.][0-9]{1,3})?"$`)

// nuloEscapado acha o caractere nulo dentro de um texto JSON. O PostgreSQL recusa
// esse caractere, e a entrada inválida viraria erro 500.
var nuloEscapado = regexp.MustCompile(`(^|[^\\])(\\\\)*\\u0000`)

// campo é um campo do struct de destino com o nome que o JSON usa.
type campo struct {
	nome string
	tipo reflect.Type
}

// LerJSON lê o corpo para destino. Erro de entrada volta 422 com o nome do campo, nunca o valor.
func LerJSON(r *http.Request, destino any) error {
	bruto, err := io.ReadAll(io.LimitReader(r.Body, limiteCorpo+1))
	if err != nil {
		return corpoInvalido()
	}
	if len(bruto) > limiteCorpo {
		return Falha(http.StatusRequestEntityTooLarge, "corpo_grande", "")
	}
	return LerObjeto(bruto, destino)
}

// LerObjeto aplica as regras do LerJSON a um objeto que veio dentro do corpo. O
// LerJSON não olha dentro de um json.RawMessage.
func LerObjeto(bruto []byte, destino any) error {
	if bytes.Equal(bytes.TrimSpace(bruto), []byte("null")) {
		return corpoInvalido()
	}

	dec := json.NewDecoder(bytes.NewReader(bruto))
	dec.DisallowUnknownFields()
	if err := dec.Decode(destino); err != nil {
		return erroDecodificacao(err, bruto, destino)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return corpoInvalido()
	}
	if nome, ok := primeiroCampoInvalido(bruto, destino); ok {
		return Falha(http.StatusUnprocessableEntity, "entrada_invalida", nome)
	}
	return nil
}

func corpoInvalido() error {
	return Falha(http.StatusUnprocessableEntity, "entrada_invalida", "corpo")
}

// erroDecodificacao traduz o erro do json para o nome do campo, sem o valor enviado.
func erroDecodificacao(err error, bruto []byte, destino any) error {
	const prefixo = "json: unknown field "
	if msg := err.Error(); strings.HasPrefix(msg, prefixo) {
		if nome, errQ := strconv.Unquote(strings.TrimPrefix(msg, prefixo)); errQ == nil {
			return Falha(http.StatusUnprocessableEntity, "entrada_invalida", nome)
		}
	}
	if nome, ok := primeiroCampoInvalido(bruto, destino); ok {
		return Falha(http.StatusUnprocessableEntity, "entrada_invalida", nome)
	}
	return corpoInvalido()
}

// primeiroCampoInvalido percorre os campos do destino na ordem do struct e devolve
// o nome JSON do primeiro que não aceita o valor enviado.
func primeiroCampoInvalido(bruto []byte, destino any) (string, bool) {
	t := reflect.TypeOf(destino)
	for t != nil && t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t == nil || t.Kind() != reflect.Struct {
		return "", false
	}
	var mapa map[string]json.RawMessage
	if err := json.Unmarshal(bruto, &mapa); err != nil {
		return "", false
	}
	campos := camposDo(t)
	for _, c := range campos {
		raw, ok := mapa[c.nome]
		if ok && !valorValido(raw, c.tipo) {
			return c.nome, true
		}
	}
	return chaveForaDoContrato(mapa, campos)
}

// chaveForaDoContrato acha a chave que o encoding/json aceitou só por ignorar
// maiúsculas. Sem isso, `QUANTIDADE` escaparia da checagem de `quantidade`.
func chaveForaDoContrato(mapa map[string]json.RawMessage, campos []campo) (string, bool) {
	for _, chave := range slices.Sorted(maps.Keys(mapa)) {
		if !slices.ContainsFunc(campos, func(c campo) bool { return c.nome == chave }) {
			return chave, true
		}
	}
	return "", false
}

// valorValido tenta decodificar raw num valor novo do tipo t. Decimal exige texto.
// Recursa em struct, ponteiro e slice, para o campo de fora ser o nome devolvido.
func valorValido(raw json.RawMessage, t reflect.Type) bool {
	raw = bytes.TrimSpace(raw)
	if bytes.Equal(raw, []byte("null")) {
		return true
	}
	if nuloEscapado.Match(raw) {
		return false
	}
	base := t
	for base.Kind() == reflect.Pointer {
		base = base.Elem()
	}
	if base == tipoDecimal {
		return formatoDecimal.Match(raw)
	}
	if !decodificaSem(raw, base) {
		return false
	}
	switch {
	case base.Kind() == reflect.Struct && raw[0] == '{':
		return structValido(raw, base)
	case (base.Kind() == reflect.Slice || base.Kind() == reflect.Array) && raw[0] == '[':
		return listaValida(raw, base.Elem())
	}
	return true
}

func structValido(raw json.RawMessage, t reflect.Type) bool {
	var mapa map[string]json.RawMessage
	if json.Unmarshal(raw, &mapa) != nil {
		return true
	}
	campos := camposDo(t)
	for _, c := range campos {
		if v, ok := mapa[c.nome]; ok && !valorValido(v, c.tipo) {
			return false
		}
	}
	_, fora := chaveForaDoContrato(mapa, campos)
	return !fora
}

func listaValida(raw json.RawMessage, item reflect.Type) bool {
	var itens []json.RawMessage
	if json.Unmarshal(raw, &itens) != nil {
		return true
	}
	return !slices.ContainsFunc(itens, func(v json.RawMessage) bool { return !valorValido(v, item) })
}

// decodificaSem decodifica raw num valor novo do tipo t, com as mesmas regras do destino.
func decodificaSem(raw json.RawMessage, t reflect.Type) bool {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	return dec.Decode(reflect.New(t).Interface()) == nil
}

// camposDo lista os campos exportados do struct, na ordem de declaração, com o nome JSON.
func camposDo(t reflect.Type) []campo {
	var saida []campo
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		nome := strings.Split(f.Tag.Get("json"), ",")[0]
		if f.Anonymous && nome == "" && f.Type.Kind() == reflect.Struct {
			saida = append(saida, camposDo(f.Type)...)
			continue
		}
		if f.PkgPath != "" {
			continue
		}
		if nome == "-" {
			continue
		}
		if nome == "" {
			nome = f.Name
		}
		saida = append(saida, campo{nome: nome, tipo: f.Type})
	}
	return saida
}

// Responder grava o corpo em JSON com o status. Codifica antes de escrever o cabeçalho.
func Responder(w http.ResponseWriter, status int, corpo any) error {
	var buf bytes.Buffer
	if err := json.NewEncoder(&buf).Encode(corpo); err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_, err := w.Write(buf.Bytes())
	return err
}
