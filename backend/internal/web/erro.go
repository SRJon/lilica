package web

import (
	"errors"
	"fmt"
	"net/http"
)

// erroAPI é o erro que vira resposta: status, código e detalhe.
type erroAPI struct {
	status  int
	codigo  string
	detalhe string
}

func (e *erroAPI) Error() string { return e.codigo }

// Falha monta o erro de API. O código vai na resposta. O detalhe só leva o nome do campo (422).
func Falha(status int, codigo, detalhe string) error {
	return &erroAPI{status: status, codigo: codigo, detalhe: detalhe}
}

var mensagens = map[int]string{
	http.StatusUnauthorized:          "Não autenticado.",
	http.StatusForbidden:             "Acesso negado.",
	http.StatusNotFound:              "Não encontrado.",
	http.StatusConflict:              "Conflito com o estado atual.",
	http.StatusGone:                  "Link vencido ou já usado.",
	http.StatusRequestEntityTooLarge: "Corpo grande demais.",
	http.StatusUnprocessableEntity:   "Entrada inválida.",
	http.StatusTooManyRequests:       "Muitas tentativas. Aguarde.",
	http.StatusInternalServerError:   "Erro interno.",
}

// corpoErro é a forma única do erro na API: {"codigo", "mensagem", "detalhe"}.
type corpoErro struct {
	Codigo   string `json:"codigo"`
	Mensagem string `json:"mensagem"`
	Detalhe  string `json:"detalhe"`
}

// converter devolve o erro de API. Qualquer outro erro vira 500 genérico.
func converter(err error) *erroAPI {
	var ea *erroAPI
	if errors.As(err, &ea) {
		return ea
	}
	return &erroAPI{status: http.StatusInternalServerError, codigo: "erro_interno"}
}

func escreverErro(w http.ResponseWriter, ea *erroAPI) {
	mensagem, ok := mensagens[ea.status]
	if !ok {
		mensagem = "Erro."
	}
	_ = Responder(w, ea.status, corpoErro{Codigo: ea.codigo, Mensagem: mensagem, Detalhe: ea.detalhe})
}

// tipoDoErro diz o que falhou sem o texto do erro, que pode trazer dado de saúde.
// Desce até a causa, porque quem envolve o erro esconde o tipo. O SQLSTATE é um
// código fixo do PostgreSQL.
func tipoDoErro(err error) string {
	for causa := errors.Unwrap(err); causa != nil; causa = errors.Unwrap(err) {
		err = causa
	}
	tipo := fmt.Sprintf("%T", err)
	if pg, ok := err.(interface{ SQLState() string }); ok {
		tipo += " " + pg.SQLState()
	}
	return tipo
}
