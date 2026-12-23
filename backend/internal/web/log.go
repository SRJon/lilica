package web

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"time"
)

type chaveLogger struct{}

type chaveRota struct{}

// rotaCasada guarda o padrão casado. O Registrar lê o ponteiro depois da rota rodar,
// porque um middleware pode trocar o *http.Request antes do mux.
type rotaCasada struct {
	padrao string
}

// loggerDe devolve o logger que o Registrar guardou no contexto.
func loggerDe(ctx context.Context) *slog.Logger {
	if l, ok := ctx.Value(chaveLogger{}).(*slog.Logger); ok {
		return l
	}
	return slog.Default()
}

// marcarRota grava no Registrar o padrão casado pelo mux. Nunca o caminho recebido.
func marcarRota(r *http.Request) {
	if h, ok := r.Context().Value(chaveRota{}).(*rotaCasada); ok {
		h.padrao = r.Pattern
	}
}

// rotaDe devolve o padrão casado, ou sem_rota quando o mux não casou nada.
func rotaDe(ctx context.Context) string {
	if h, ok := ctx.Value(chaveRota{}).(*rotaCasada); ok && h.padrao != "" {
		return h.padrao
	}
	return "sem_rota"
}

// escrita guarda o status que saiu, para o log.
type escrita struct {
	http.ResponseWriter
	status  int
	escrito bool
}

func (e *escrita) WriteHeader(codigo int) {
	if !e.escrito {
		e.status = codigo
		e.escrito = true
	}
	e.ResponseWriter.WriteHeader(codigo)
}

func (e *escrita) Write(b []byte) (int, error) {
	if !e.escrito {
		e.status = http.StatusOK
		e.escrito = true
	}
	return e.ResponseWriter.Write(b)
}

func (e *escrita) Unwrap() http.ResponseWriter { return e.ResponseWriter }

// Registrar envolve o roteador: guarda o logger no contexto, segura pânico em 500 e
// escreve uma linha por requisição com método, padrão da rota, status e duração.
// O log não leva corpo, query nem id, e o pânico sai só com o tipo.
func Registrar(logger *slog.Logger, proximo http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		inicio := time.Now()
		sw := &escrita{ResponseWriter: w, status: http.StatusOK}
		casada := &rotaCasada{}
		ctx := context.WithValue(r.Context(), chaveLogger{}, logger)
		ctx = context.WithValue(ctx, chaveRota{}, casada)
		r2 := r.WithContext(ctx)
		defer func() {
			if v := recover(); v != nil {
				logger.Error("panico", "tipo", fmt.Sprintf("%T", v), "rota", rotaDe(ctx))
				if !sw.escrito {
					escreverErro(sw, &erroAPI{status: http.StatusInternalServerError, codigo: "erro_interno"})
				}
			}
			logger.Info("requisicao",
				"metodo", r.Method,
				"rota", rotaDe(ctx),
				"status", sw.status,
				"duracao_ms", time.Since(inicio).Milliseconds(),
			)
		}()
		proximo.ServeHTTP(sw, r2)
	})
}
