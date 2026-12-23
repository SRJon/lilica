package push

import (
	"context"
	"errors"
)

// ErrTokenInvalido indica que o provedor recusou o token do aparelho.
var ErrTokenInvalido = errors.New("push: token inválido")

// Emissor envia um aviso do tipo dado ao aparelho do token.
type Emissor interface {
	Enviar(ctx context.Context, token string, tipo Tipo) error
}

// Mudo não envia nada. A produção sem credencial usa este emissor.
type Mudo struct{}

// Enviar descarta o aviso e devolve nil.
func (Mudo) Enviar(context.Context, string, Tipo) error {
	return nil
}
