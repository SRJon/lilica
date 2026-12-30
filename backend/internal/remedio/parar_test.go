package remedio

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

const motivoDaParada = "O tratamento acabou"

func (c cenario) pedirParada(t *testing.T, usuario uuid.UUID, remedio string, b corpo) *httptest.ResponseRecorder {
	t.Helper()
	return c.pedir(t, http.MethodPost, usuario, "/"+remedio+"/paradas", b)
}

func corpoDaParada(id uuid.UUID) corpo { return corpo{"id": id, "motivo": motivoDaParada} }

// exigirParado confere o status e a ficha com a parada dada.
func exigirParado(t *testing.T, w *httptest.ResponseRecorder, status int, remedio, prescricao, parada, autor uuid.UUID) {
	t.Helper()
	f := lerFicha(t, w, status)
	if f.ID != remedio || f.Parada == nil {
		t.Fatalf("ficha = %s, esperado o remédio com a parada", w.Body)
	}
	p := f.Parada
	if p.ID != parada || p.Autor.ID != autor || p.Motivo != motivoDaParada {
		t.Errorf("parada = %+v, esperado %v, de %v", p, parada, autor)
	}
	if len(p.Prescricoes) != 1 || p.Prescricoes[0].ID != prescricao || len(f.Prescricoes) != 0 {
		t.Errorf("prescrições = %+v e em vigor %+v, esperado só %v, na parada", p.Prescricoes, f.Prescricoes, prescricao)
	}
}

// RF-39 e RF-51: os dois papéis param. A parada nova volta 201, e o que não grava volta 200.
func TestRotaParar(t *testing.T) {
	c := novoCenario(t)
	for nome, usuario := range map[string]uuid.UUID{"responsavel": c.Responsavel, "cuidadora": c.Cuidadoras[0]} {
		t.Run(nome, func(t *testing.T) {
			remedio := c.cadastrar(t, corpo{"nome": "Remédio de " + nome})
			prescricao, parada := c.prescrever(t, remedio, amanha(t)), uuid.New()
			antes := c.gravado(t)
			exigirParado(t, c.pedirParada(t, usuario, remedio.String(), corpoDaParada(parada)), http.StatusCreated, remedio, prescricao, parada, usuario)
			depois := c.gravado(t)
			// O aviso vai às outras três pessoas da família.
			if esperado := (gravado{antes.alteracoes + 1, antes.avisos + 3, antes.abertas + 1, antes.desfeitas, antes.encerradas + 1}); depois != esperado {
				t.Errorf("gravado = %+v, esperado %+v", depois, esperado)
			}

			exigirParado(t, c.pedirParada(t, usuario, remedio.String(), corpoDaParada(parada)), http.StatusOK, remedio, prescricao, parada, usuario)
			// Outro id, de outra pessoa: a ficha traz a parada que existe.
			exigirParado(t, c.pedirParada(t, c.Cuidadoras[1], remedio.String(), corpoDaParada(uuid.New())), http.StatusOK, remedio, prescricao, parada, usuario)
			if repetido := c.gravado(t); repetido != depois {
				t.Errorf("a repetição gravou: %+v, antes %+v", repetido, depois)
			}

			// O envio atrasado depois do desfazer volta com a ficha em uso.
			lerFicha(t, c.desfazer(t, usuario, remedio, parada, corpo{}), http.StatusOK)
			f := lerFicha(t, c.pedirParada(t, usuario, remedio.String(), corpoDaParada(parada)), http.StatusOK)
			if f.Parada != nil || len(f.Prescricoes) != 1 || f.Prescricoes[0].ID != prescricao {
				t.Errorf("ficha = %+v, esperado em uso com a mesma prescrição", f)
			}
		})
	}
}

// RF-51: a resposta é a mesma para qualquer dono do id, sem nada da parada dele.
func TestRotaPararIdDeOutro(t *testing.T) {
	a := novoCenario(t)
	b := a.outraFamilia(t)
	parado, _, minha := a.parado(t, "Parado", time.Hour)
	emUso := a.cadastrar(t, corpo{"nome": "Em uso"})
	_, _, alheia := b.parado(t, "Alheio", time.Hour)
	const esperado = `{"codigo":"id_em_uso","mensagem":"Conflito com o estado atual.","detalhe":""}`
	for nome, caso := range map[string]struct{ usuario, remedio, id uuid.UUID }{
		"de outra pessoa":  {a.Cuidadoras[0], parado, minha},
		"de outro remédio": {a.Responsavel, emUso, minha},
		"de outra família": {a.Responsavel, emUso, alheia},
	} {
		t.Run(nome, func(t *testing.T) {
			var w *httptest.ResponseRecorder
			a.recusar(t, func() *httptest.ResponseRecorder {
				w = a.pedirParada(t, caso.usuario, caso.remedio.String(), corpoDaParada(caso.id))
				return w
			}, http.StatusConflict, "id_em_uso", "")
			if strings.TrimSpace(w.Body.String()) != esperado {
				t.Errorf("resposta = %s, esperado %s", w.Body, esperado)
			}
		})
	}
}

// RF-52
func TestRotaPararCorpo(t *testing.T) {
	c := novoCenario(t)
	remedio := c.cadastrar(t, nil).String()
	valido := corpoDaParada(uuid.New())
	for _, caso := range []struct {
		nome    string
		b       corpo
		detalhe string
	}{
		{"sem id", corpo{"motivo": motivoDaParada}, "id"},
		{"id nulo", valido.com(corpo{"id": nil}), "id"},
		{"id zerado", valido.com(corpo{"id": uuid.Nil}), "id"},
		{"id fora do formato", valido.com(corpo{"id": "nao-e-id"}), "id"},
		{"sem motivo", corpo{"id": uuid.New()}, "motivo"},
		{"motivo só de espaço", valido.com(corpo{"motivo": "  "}), "motivo"},
		{"motivo de outro tipo", valido.com(corpo{"motivo": 1}), "motivo"},
		{"chave desconhecida", valido.com(corpo{"parado_em": "2026-03-02T13:00:00Z"}), "parado_em"},
		{"corpo nulo", nil, "corpo"},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			c.recusar(t, func() *httptest.ResponseRecorder {
				return c.pedirParada(t, c.Responsavel, remedio, caso.b)
			}, http.StatusUnprocessableEntity, "entrada_invalida", caso.detalhe)
		})
	}
	lerFicha(t, c.pedirParada(t, c.Responsavel, remedio, valido), http.StatusCreated)
}

// A resposta ao remédio alheio é igual à do que não existe.
func TestPararOutraFamilia(t *testing.T) {
	a := novoCenario(t)
	b := a.outraFamilia(t)
	alheio := b.cadastrar(t, nil).String()
	inexistente := a.pedirParada(t, a.Responsavel, uuid.NewString(), corpoDaParada(uuid.New())).Body.String()

	naPorta := a
	naPorta.Paciente = b.Paciente
	for nome, pedir := range map[string]func() *httptest.ResponseRecorder{
		"remédio alheio": func() *httptest.ResponseRecorder {
			return a.pedirParada(t, a.Responsavel, alheio, corpoDaParada(uuid.New()))
		},
		"paciente alheio": func() *httptest.ResponseRecorder {
			return naPorta.pedirParada(t, a.Responsavel, alheio, corpoDaParada(uuid.New()))
		},
		"remédio que não existe": func() *httptest.ResponseRecorder {
			return a.pedirParada(t, a.Responsavel, uuid.NewString(), corpoDaParada(uuid.New()))
		},
		"remédio fora do formato": func() *httptest.ResponseRecorder {
			return a.pedirParada(t, a.Responsavel, "nao-e-id", corpoDaParada(uuid.New()))
		},
	} {
		t.Run(nome, func(t *testing.T) {
			var w *httptest.ResponseRecorder
			a.recusar(t, func() *httptest.ResponseRecorder { w = pedir(); return w }, http.StatusNotFound, "nao_encontrado", "")
			if w.Body.String() != inexistente {
				t.Errorf("resposta = %s, esperado igual à do remédio que não existe: %s", w.Body, inexistente)
			}
		})
	}
	lerFicha(t, b.pedirParada(t, b.Responsavel, alheio, corpoDaParada(uuid.New())), http.StatusCreated)
}
