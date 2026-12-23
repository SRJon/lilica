// Package web dá às rotas a mesma forma de entrada, erro e log.
package web

import (
	"net/http"
)

// Handler é o formato de todo handler de rota. Devolver erro vira resposta padronizada.
type Handler func(w http.ResponseWriter, r *http.Request) error

// Logado, em `Papeis`, marca a rota que só exige sessão, sem paciente no caminho.
// A marca é explícita porque rota sem papel e sem `Publica` nega o acesso.
const Logado = "logado"

// Rota descreve uma rota da API.
type Rota struct {
	Metodo  string
	Padrao  string
	Publica bool
	Papeis  []string
	Handler Handler
}

// Montar registra a rota no mux com o padrão "MÉTODO /caminho".
func (rt Rota) Montar(mux *http.ServeMux) {
	mux.Handle(rt.Metodo+" "+rt.Padrao, Adaptar(rt.Handler))
}

// Adaptar leva o erro do handler até a resposta. Erro comum vira 500, e o log não leva o texto dele.
func Adaptar(h Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		marcarRota(r)
		err := h(w, r)
		if err == nil {
			return
		}
		ea := converter(err)
		if ea.status >= http.StatusInternalServerError {
			loggerDe(r.Context()).Error("erro_interno", "tipo", tipoDoErro(err), "rota", rotaDe(r.Context()))
		}
		escreverErro(w, ea)
	})
}
