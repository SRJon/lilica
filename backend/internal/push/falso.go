package push

import (
	"context"
	"sync"
)

// Envio é um aviso registrado pelo Falso.
type Envio struct {
	Token string
	Tipo  Tipo
}

// Falso guarda os envios em memória, na ordem em que chegaram. Para testes.
type Falso struct {
	mu         sync.Mutex
	envios     []Envio
	programado error
}

// Programar faz a próxima chamada de Enviar devolver err, sem registrar o envio.
func (f *Falso) Programar(err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.programado = err
}

// Enviar registra o envio, ou devolve o erro programado e não registra nada.
func (f *Falso) Enviar(_ context.Context, token string, tipo Tipo) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.programado != nil {
		err := f.programado
		f.programado = nil
		return err
	}
	f.envios = append(f.envios, Envio{Token: token, Tipo: tipo})
	return nil
}

// Envios devolve uma cópia dos envios registrados, na ordem de chegada.
func (f *Falso) Envios() []Envio {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]Envio(nil), f.envios...)
}
