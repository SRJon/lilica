package montagem

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	_ "time/tzdata"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/agendador"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/comando"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	origem        = "https://lilica.example"
	senha         = "senha-ficticia-7319"
	naoAchado     = `{"codigo":"nao_encontrado","mensagem":"Não encontrado.","detalhe":""}`
	semSessao     = `{"codigo":"nao_autenticado","mensagem":"Não autenticado.","detalhe":""}`
	doPaciente    = "/api/pacientes/{paciente}"
	prazoDaEspera = 10 * time.Second
)

type objeto = map[string]any

// registroDeLog aceita escrita de várias goroutines.
type registroDeLog struct {
	mu    sync.Mutex
	texto bytes.Buffer
}

func (l *registroDeLog) Write(b []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.texto.Write(b)
}

func (l *registroDeLog) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.texto.String()
}

// novoLog troca também o logger padrão, que o agendador e o aviso usam.
func novoLog(t *testing.T) (*registroDeLog, *slog.Logger) {
	t.Helper()
	saida := &registroDeLog{}
	logger := slog.New(slog.NewTextHandler(saida, &slog.HandlerOptions{Level: slog.LevelDebug}))
	antigo := slog.Default()
	slog.SetDefault(logger)
	t.Cleanup(func() { slog.SetDefault(antigo) })
	return saida, logger
}

type api struct {
	pool    *pgxpool.Pool
	handler http.Handler
	rotas   []web.Rota
	log     *registroDeLog
	hash    string // da constante senha
}

func novaAPI(t *testing.T) api {
	t.Helper()
	pool := testebanco.Novo(t)
	saida, logger := novoLog(t)
	hash, err := credencial.GerarHash(senha)
	if err != nil {
		t.Fatal(err)
	}
	d := Dependencias{
		Pool: pool, Contas: conta.Novo(pool, config.Config{URLPublica: origem, CookieSeguro: true}),
		URLPublica: origem, Logger: logger,
	}
	return api{pool: pool, handler: Servidor(d), rotas: Rotas(d), log: saida, hash: hash}
}

func (a api) executar(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := a.pool.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func (a api) sessao(t *testing.T, usuario uuid.UUID) string {
	t.Helper()
	token := uuid.NewString()
	a.executar(t, `INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	return token
}

// chamar faz o pedido como o APK. Sem token, vai sem sessão. Corpo nil vai vazio.
func (a api) chamar(t *testing.T, token, metodo, caminho string, corpo any) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(metodo, caminho, bytes.NewReader(emJSON(t, corpo)))
	r.Header.Set("X-Lilica-Cliente", "android")
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	a.handler.ServeHTTP(w, r)
	return w
}

func emJSON(t *testing.T, corpo any) []byte {
	t.Helper()
	if corpo == nil {
		return nil
	}
	bruto, err := json.Marshal(corpo)
	if err != nil {
		t.Fatal(err)
	}
	return bruto
}

// ler exige o status e devolve o corpo.
func ler(t *testing.T, w *httptest.ResponseRecorder, status int) (corpo objeto) {
	t.Helper()
	if w.Code != status {
		t.Fatalf("status = %d %s, quer %d", w.Code, w.Body, status)
	}
	if w.Body.Len() == 0 {
		return nil
	}
	if err := json.Unmarshal(w.Body.Bytes(), &corpo); err != nil {
		t.Fatal(err)
	}
	return corpo
}

func exigirCorpo(t *testing.T, w *httptest.ResponseRecorder, status int, corpo string) {
	t.Helper()
	if obtido := strings.TrimSpace(w.Body.String()); w.Code != status || obtido != corpo {
		t.Errorf("resposta = %d %s, quer %d %s", w.Code, obtido, status, corpo)
	}
}

func exigirIgual(t *testing.T, o string, obtido, esperado any) {
	t.Helper()
	if !reflect.DeepEqual(obtido, esperado) {
		t.Fatalf("%s = %v, quer %v", o, obtido, esperado)
	}
}

func itens(o objeto, chave string) (saida []objeto) {
	lista, _ := o[chave].([]any)
	for _, item := range lista {
		saida = append(saida, item.(objeto))
	}
	return saida
}

func texto(t time.Time) string { return t.UTC().Format(time.RFC3339) }

// cenario é uma família com um item de cada tipo que aparece no caminho das rotas.
type cenario struct {
	testebanco.FamiliaFicticia
	remedio, prescricao, relato, reposicao, dispositivo uuid.UUID
	// O parado é outro remédio: as rotas de dose e de prescrição pedem um em uso.
	parado, parada uuid.UUID
	prevista       time.Time
}

func (a api) novoCenario(t *testing.T) cenario {
	t.Helper()
	c := cenario{
		FamiliaFicticia: testebanco.Familia(t, a.pool),
		remedio:         uuid.New(), prescricao: uuid.New(), relato: uuid.New(), reposicao: uuid.New(), dispositivo: uuid.New(),
		parado: uuid.New(),
	}
	a.executar(t, `UPDATE usuarios SET senha_hash = $1 WHERE id = $2`, a.hash, c.Responsavel)
	a.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Losartana fictícia', 'comprimido', 'oral', 30, false, 10)`, c.remedio, c.Paciente)
	a.executar(t, `INSERT INTO reposicoes (id, paciente_id, remedio_id) VALUES ($1, $2, $3)`, c.reposicao, c.Paciente, c.remedio)
	a.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Dipirona fictícia', 'comprimido', 'oral', 30, false, 10)`, c.parado, c.Paciente)
	c.parada = testebanco.Parada(t, a.pool, testebanco.NovaParada{
		Paciente: c.Paciente, Remedio: c.parado, Autor: c.Responsavel, Em: time.Now().Add(-time.Hour),
	})

	// A atual substituiu outra, para `voltar` ter para onde ir.
	serie := uuid.New()
	ontem := time.Now().In(saoPaulo(t)).AddDate(0, 0, -1)
	c.prevista = time.Date(ontem.Year(), ontem.Month(), ontem.Day(), 8, 0, 0, 0, saoPaulo(t))
	// As duas vão num comando só, porque a série tem uma sem substituta por vez.
	a.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, fim, substituida_por, autor_id)
		VALUES ($1, $2, $3, $1, 'fixa', 1, '{08:00}', '2026-01-01', '2026-01-31', $4, $5),
			($4, $2, $3, $1, 'fixa', 1, '{08:00}', '2026-02-01', NULL, NULL, $5)`,
		serie, c.Paciente, c.remedio, c.prescricao, c.Responsavel)

	// Dois relatos da mesma dose, e o segundo em conflito.
	primeiro := uuid.New()
	for i, relato := range []uuid.UUID{primeiro, c.relato} {
		var com *uuid.UUID
		if i == 1 {
			com = &primeiro
		}
		a.executar(t, `INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia, remedio_id, prescricao_id,
				prevista_para, resultado, quantidade, conflito_com)
			VALUES ($1, $2, 'dose', $3, $4, $5, $6, $7, $4, 'dada', 1, $8)`,
			relato, c.Paciente, c.Cuidadoras[i], c.prevista, c.prevista.Format(time.DateOnly), c.remedio, c.prescricao, com)
	}
	a.executar(t, `INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, registro_id, ocorrido_em, autor_id)
		VALUES ($1, $2, $3, -1, 'dose', $4, $5, $6)`, uuid.New(), c.Paciente, c.remedio, primeiro, c.prevista, c.Cuidadoras[0])
	a.executar(t, `WITH s AS (INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($2, $3, now() + interval '1 day') RETURNING id)
		INSERT INTO dispositivos (id, usuario_id, sessao_id, token, plataforma) SELECT $1, $2, id, $4, 'android' FROM s`,
		c.dispositivo, c.Responsavel, credencial.HashDoToken(uuid.NewString()), "token-"+c.dispositivo.String())
	return c
}

func saoPaulo(t *testing.T) *time.Location {
	t.Helper()
	fuso, err := time.LoadLocation("America/Sao_Paulo")
	if err != nil {
		t.Fatal(err)
	}
	return fuso
}

// idsDoCaminho dá o item do cenário a cada parâmetro. Parâmetro novo entra aqui.
var idsDoCaminho = map[string]func(cenario) uuid.UUID{
	"usuario":    func(c cenario) uuid.UUID { return c.Cuidadoras[2] },
	"remedio":    func(c cenario) uuid.UUID { return c.remedio },
	"prescricao": func(c cenario) uuid.UUID { return c.prescricao },
	"parada":     func(c cenario) uuid.UUID { return c.parada },
	"registro":   func(c cenario) uuid.UUID { return c.relato },
	"reposicao":  func(c cenario) uuid.UUID { return c.reposicao },
	"id":         func(c cenario) uuid.UUID { return c.dispositivo },
}

func regraFixa(outros objeto) objeto {
	saida := objeto{"id": uuid.NewString(), "tipo": "fixa", "quantidade": "1", "horarios": []string{"08:00"}}
	for k, v := range outros {
		saida[k] = v
	}
	return saida
}

func dadosDoRemedio(outros objeto) objeto {
	saida := objeto{
		"nome": "Losartana fictícia", "unidade": "comprimido", "via": "oral", "rendimento": "30", "exige_receita": false,
	}
	for k, v := range outros {
		saida[k] = v
	}
	return saida
}

// corpos tem um corpo válido para cada rota com sessão que grava, com os itens do
// cenário. Rota nova entra aqui, e corpo nulo diz que ela não tem corpo.
var corpos = map[string]func(cenario) any{
	"DELETE /api/sessoes/atual": nil,
	"POST /api/eu/termo":        nil,
	"PUT /api/dispositivos/{id}": func(cenario) any {
		return objeto{"token": uuid.NewString(), "plataforma": "android"}
	},
	"DELETE /api/dispositivos/{id}": nil,
	"PUT " + doPaciente: func(cenario) any {
		return objeto{"nome": "Pessoa Fictícia", "nascimento": nil, "alergias": "", "fuso": "America/Sao_Paulo", "hora_resumo": "20:00"}
	},
	"POST " + doPaciente + "/convites":                     func(cenario) any { return objeto{"papel": "cuidadora"} },
	"POST " + doPaciente + "/equipe/{usuario}/redefinicao": nil,
	"POST " + doPaciente + "/equipe/{usuario}/remover":     nil,
	"POST " + doPaciente + "/equipe/{usuario}/reativar":    nil,
	"POST " + doPaciente + "/remedios":                     func(cenario) any { return dadosDoRemedio(objeto{"id": uuid.NewString()}) },
	"PUT " + doPaciente + "/remedios/{remedio}": func(cenario) any {
		return dadosDoRemedio(objeto{"motivo": "Caixa nova", "validade_aberto_dias": nil, "prazo_aviso_dias": 10, "saldo_minimo_doses": nil})
	},
	"POST " + doPaciente + "/remedios/{remedio}/paradas": func(cenario) any {
		return objeto{"id": uuid.NewString(), "motivo": "O tratamento acabou"}
	},
	"POST " + doPaciente + "/remedios/{remedio}/paradas/{parada}/desfazer": func(cenario) any { return objeto{} },
	"POST " + doPaciente + "/remedios/{remedio}/prescricoes":               func(cenario) any { return regraFixa(nil) },
	"POST " + doPaciente + "/prescricoes/{prescricao}/alterar": func(cenario) any {
		return regraFixa(objeto{"motivo": "Médico alterou", "comecar_agora": false})
	},
	"POST " + doPaciente + "/prescricoes/{prescricao}/voltar": func(cenario) any {
		return objeto{"id": uuid.NewString(), "motivo": "Alteração errada"}
	},
	"POST " + doPaciente + "/doses": func(c cenario) any {
		return objeto{
			"id": uuid.NewString(), "prescricao_id": c.prescricao, "prevista_para": texto(c.prevista),
			"ocorrido_em": texto(c.prevista), "resultado": "dada", "origem": "na_hora", "confirmacoes": []string{},
		}
	},
	"POST " + doPaciente + "/doses/{registro}/resolver": func(cenario) any { return objeto{"resposta": "mesma_dose"} },
	"POST " + doPaciente + "/registros": func(cenario) any {
		return objeto{"id": uuid.NewString(), "tipo": "diario", "ocorrido_em": texto(time.Now()), "dados": objeto{"como_passou": "bem"}}
	},
	"POST " + doPaciente + "/registros/{registro}/anular": func(cenario) any { return objeto{"motivo": "Digitei errado"} },
	"POST " + doPaciente + "/remedios/{remedio}/entradas": func(cenario) any {
		return objeto{"id": uuid.NewString(), "embalagens": 1, "ocorrido_em": texto(time.Now())}
	},
	"POST " + doPaciente + "/remedios/{remedio}/contagens": func(cenario) any {
		return objeto{"id": uuid.NewString(), "quantidade": "17", "ocorrido_em": texto(time.Now())}
	},
	"POST " + doPaciente + "/remedios/{remedio}/aberturas": func(cenario) any {
		return objeto{"id": uuid.NewString(), "aberta_em": texto(time.Now())}
	},
	"POST " + doPaciente + "/reposicoes/{reposicao}/assumir": nil,
	"POST " + doPaciente + "/reposicoes/{reposicao}/receita": nil,
	"POST " + doPaciente + "/plantao/assumir":                nil,
	"POST " + doPaciente + "/apagar": func(cenario) any {
		return objeto{"senha": senha, "nome": "Pessoa Fictícia"}
	},
}

// itemNoCorpo lista a rota que recebe o item de paciente pelo corpo.
var itemNoCorpo = []string{"POST " + doPaciente + "/doses"}

var parametro = regexp.MustCompile(`\{([^}]+)\}`)

func nomeDa(rota web.Rota) string { return rota.Metodo + " " + rota.Padrao }

func dePaciente(rota web.Rota) bool { return strings.Contains(rota.Padrao, "{paciente}") }

// temItem diz se a rota recebe o id de algo que pertence a alguém.
func temItem(rota web.Rota) bool {
	return parametro.MatchString(strings.ReplaceAll(rota.Padrao, "{paciente}", "")) || slices.Contains(itemNoCorpo, nomeDa(rota))
}

// pedir chama a rota no paciente dado, com os itens do cenário c. Rota sem caso
// definido falha o teste.
func (a api) pedir(t *testing.T, token string, rota web.Rota, paciente string, c cenario) *httptest.ResponseRecorder {
	t.Helper()
	if strings.Contains(rota.Padrao, "{parada}") {
		c.remedio = c.parado
	}
	caminho := parametro.ReplaceAllStringFunc(rota.Padrao, func(p string) string {
		nome := strings.Trim(p, "{}")
		if nome == "paciente" {
			return paciente
		}
		id, ok := idsDoCaminho[nome]
		if !ok {
			t.Fatalf("parâmetro {%s} sem caso: defina em idsDoCaminho", nome)
		}
		return id(c).String()
	})
	var corpo any
	if rota.Metodo != http.MethodGet {
		montar, ok := corpos[nomeDa(rota)]
		if !ok {
			t.Fatal("rota sem caso: defina em corpos")
		}
		if montar != nil {
			corpo = montar(c)
		}
	}
	return a.chamar(t, token, rota.Metodo, caminho, corpo)
}

// ator é quem a rota aceita na família.
func ator(rota web.Rota, c cenario) uuid.UUID {
	if slices.Contains(rota.Papeis, "cuidadora") && !slices.Contains(rota.Papeis, "responsavel") {
		return c.Cuidadoras[0]
	}
	return c.Responsavel
}

func exigirSucesso(t *testing.T, w *httptest.ResponseRecorder) {
	t.Helper()
	if w.Code < 200 || w.Code > 299 {
		t.Errorf("o dono recebeu %d %s: o caso não prova o isolamento", w.Code, w.Body)
	}
}

// RF-02
func TestTodaRotaIsolada(t *testing.T) {
	a := novaAPI(t)
	vizinha := a.novoCenario(t)
	responsavelDeFora, cuidadoraDeFora := a.sessao(t, vizinha.Responsavel), a.sessao(t, vizinha.Cuidadoras[0])
	testadas := 0
	for _, rota := range a.rotas {
		if !dePaciente(rota) {
			continue
		}
		testadas++
		t.Run(nomeDa(rota), func(t *testing.T) {
			c := a.novoCenario(t)
			// A removida mantém uma sessão viva: quem barra é o vínculo.
			a.executar(t, `UPDATE membros SET situacao = 'removido' WHERE paciente_id = $1 AND usuario_id = $2`, c.Paciente, c.Cuidadoras[1])
			for _, token := range []string{responsavelDeFora, cuidadoraDeFora, a.sessao(t, c.Cuidadoras[1])} {
				exigirCorpo(t, a.pedir(t, token, rota, c.Paciente.String(), c), http.StatusNotFound, naoAchado)
				// Paciente que não existe volta o mesmo corpo.
				exigirCorpo(t, a.pedir(t, token, rota, uuid.NewString(), c), http.StatusNotFound, naoAchado)
				exigirCorpo(t, a.pedir(t, token, rota, "1", c), http.StatusNotFound, naoAchado)
			}
			exigirSucesso(t, a.pedir(t, a.sessao(t, ator(rota, c)), rota, c.Paciente.String(), c))
		})
	}
	if testadas == 0 {
		t.Error("nenhuma rota de paciente")
	}
}

func TestTodaRotaExigeLogin(t *testing.T) {
	a := novaAPI(t)
	c := a.novoCenario(t)
	publicas := []string{}
	for _, rota := range a.rotas {
		if rota.Publica {
			publicas = append(publicas, nomeDa(rota))
			continue
		}
		t.Run(nomeDa(rota), func(t *testing.T) {
			for _, token := range []string{"", "token-que-nao-existe"} {
				exigirCorpo(t, a.pedir(t, token, rota, c.Paciente.String(), c), http.StatusUnauthorized, semSessao)
			}
		})
	}
	slices.Sort(publicas)
	exigirIgual(t, "rotas públicas", publicas, []string{
		"GET /api/saude", "POST /api/convites/consultar", "POST /api/convites/usar", "POST /api/sessoes",
	})
}

// RF-02
func TestItemDeOutroPaciente(t *testing.T) {
	a := novaAPI(t)
	minha := a.novoCenario(t)
	testadas := 0
	for _, rota := range a.rotas {
		if !temItem(rota) {
			continue
		}
		testadas++
		t.Run(nomeDa(rota), func(t *testing.T) {
			alheia := a.novoCenario(t)
			dono := a.sessao(t, alheia.Responsavel)
			antes := a.retrato(t, dono, alheia)

			w := a.pedir(t, a.sessao(t, ator(rota, minha)), rota, minha.Paciente.String(), alheia)
			if nomeDa(rota) == "PUT /api/dispositivos/{id}" {
				// O contrato dá 409 ao id que o cliente gera e outra pessoa já usou.
				ler(t, w, http.StatusConflict)
			} else {
				exigirCorpo(t, w, http.StatusNotFound, naoAchado)
			}

			if a.retrato(t, dono, alheia) != antes {
				t.Error("o pedido recusado alterou o item alheio")
			}
			exigirSucesso(t, a.pedir(t, a.sessao(t, ator(rota, alheia)), rota, alheia.Paciente.String(), alheia))
		})
	}
	if testadas == 0 {
		t.Error("nenhuma rota com item")
	}
}

// retrato é tudo que a API guarda da família, mais o aparelho dela.
func (a api) retrato(t *testing.T, token string, c cenario) string {
	t.Helper()
	arquivo := ler(t, a.chamar(t, token, "GET", "/api/pacientes/"+c.Paciente.String()+"/exportacao", nil), http.StatusOK)
	var aparelho string
	if err := a.pool.QueryRow(t.Context(), `SELECT d::text FROM dispositivos d WHERE id = $1`, c.dispositivo).Scan(&aparelho); err != nil {
		t.Fatal(err)
	}
	return string(emJSON(t, arquivo["tabelas"])) + aparelho
}

// RF-01
func TestQuatroPessoas(t *testing.T) {
	a := novaAPI(t)
	f := testebanco.Familia(t, a.pool)
	a.executar(t, `UPDATE usuarios SET senha_hash = $1`, a.hash)
	raiz := "/api/pacientes/" + f.Paciente.String()
	pessoas := append([]uuid.UUID{f.Responsavel}, f.Cuidadoras[:]...)
	tokens := []string{}
	for i, pessoa := range pessoas {
		var telefone string
		if err := a.pool.QueryRow(t.Context(), `SELECT telefone FROM usuarios WHERE id = $1`, pessoa).Scan(&telefone); err != nil {
			t.Fatal(err)
		}
		token := ler(t, a.chamar(t, "", "POST", "/api/sessoes", objeto{"telefone": telefone, "senha": senha}), http.StatusCreated)["token"].(string)
		tokens = append(tokens, token)

		papel := "cuidadora"
		if i == 0 {
			papel = "responsavel"
		}
		eu := ler(t, a.chamar(t, token, "GET", "/api/eu", nil), http.StatusOK)
		exigirIgual(t, "quem entrou", eu["usuario"].(objeto)["id"], any(pessoa.String()))
		vinculos := itens(eu, "pacientes")
		if len(vinculos) != 1 || vinculos[0]["id"] != f.Paciente.String() || vinculos[0]["papel"] != papel {
			t.Fatalf("pacientes = %v", vinculos)
		}
		for _, rota := range a.rotas {
			if !dePaciente(rota) || temItem(rota) || rota.Metodo != http.MethodGet {
				continue
			}
			status := http.StatusForbidden
			if slices.Contains(rota.Papeis, papel) {
				status = http.StatusOK
			}
			if w := a.pedir(t, token, rota, f.Paciente.String(), cenario{}); w.Code != status {
				t.Errorf("%s em %s = %d, quer %d", papel, nomeDa(rota), w.Code, status)
			}
		}
		ler(t, a.chamar(t, token, "POST", raiz+"/registros", corpos["POST "+doPaciente+"/registros"](cenario{})), http.StatusCreated)
	}
	// Cada login vê o que os quatro gravaram, com o autor certo.
	for _, token := range tokens {
		autores := map[any]bool{}
		for _, r := range itens(ler(t, a.chamar(t, token, "GET", raiz+"/registros", nil), http.StatusOK), "itens") {
			autores[r["autor"].(objeto)["id"]] = true
		}
		for _, pessoa := range pessoas {
			if !autores[pessoa.String()] {
				t.Errorf("falta o registro de %s", pessoa)
			}
		}
	}
}

// fusoDoMeioDia põe o relógio de verdade perto do meio-dia do paciente: a dose de
// daqui a uma hora nunca cai no dia seguinte.
func fusoDoMeioDia(t *testing.T) (string, *time.Location) {
	t.Helper()
	// O sinal da área Etc é invertido: Etc/GMT-3 está três horas à frente.
	nome := fmt.Sprintf("Etc/GMT%+d", time.Now().UTC().Hour()-12)
	fuso, err := time.LoadLocation(nome)
	if err != nil {
		t.Fatal(err)
	}
	return nome, fuso
}

// umDia vive um dia da família por HTTP e devolve o que nunca pode ir para o log.
func umDia(t *testing.T, a api) (segredos []string) {
	t.Helper()
	const (
		remedioNome = "Losartana fictícia 50 mg"
		foneDaBia   = "+5500911110001"
		foneDaAna   = "+5500911110002"
		foneDaCelia = "+5500911110003"
	)
	segredos = []string{
		"Losartana", "Lúcia", "Bia", "Ana", "Célia", "Fictícia", "Dipirona", "Comeu pouco", "Dia tranquilo", senha,
		foneDaBia, foneDaAna, foneDaCelia, "token-de-push",
	}
	err := comando.CriarResponsavel(t.Context(), a.pool, strings.NewReader(senha+"\n"),
		[]string{"--telefone", foneDaBia, "--nome", "Bia Fictícia", "--paciente", "Dona Lúcia"})
	if err != nil {
		t.Fatal(err)
	}

	bia := ler(t, a.chamar(t, "", "POST", "/api/sessoes", objeto{"telefone": foneDaBia, "senha": senha, "aparelho": "Celular da Bia"}), 201)["token"].(string)
	eu := ler(t, a.chamar(t, bia, "GET", "/api/eu", nil), 200)
	exigirIgual(t, "termo antes do aceite", eu["termo_aceito_em"], nil)
	raiz := "/api/pacientes/" + itens(eu, "pacientes")[0]["id"].(string)
	exigirIgual(t, "sem termo", ler(t, a.chamar(t, bia, "GET", raiz, nil), 403)["codigo"], any("termo_pendente"))
	ler(t, a.chamar(t, bia, "POST", "/api/eu/termo", nil), 204)

	nomeDoFuso, fuso := fusoDoMeioDia(t)
	ler(t, a.chamar(t, bia, "PUT", raiz, objeto{
		"nome": "Dona Lúcia", "nascimento": "1940-05-10", "alergias": "Dipirona", "fuso": nomeDoFuso, "hora_resumo": "20:00",
	}), 200)

	remedio, prescricao := uuid.NewString(), uuid.NewString()
	ficha := raiz + "/remedios/" + remedio
	ler(t, a.chamar(t, bia, "GET", "/api/catalogo?q=Losartana", nil), 200)
	ler(t, a.chamar(t, bia, "POST", raiz+"/remedios", dadosDoRemedio(objeto{"id": remedio, "nome": remedioNome})), 201)
	ler(t, a.chamar(t, bia, "POST", ficha+"/entradas", objeto{"id": uuid.NewString(), "embalagens": 2, "ocorrido_em": texto(time.Now())}), 201)
	horario := time.Now().In(fuso).Add(time.Hour).Format("15:04")
	ler(t, a.chamar(t, bia, "POST", ficha+"/prescricoes", regraFixa(objeto{"id": prescricao, "quantidade": "1.5", "horarios": []string{horario}})), 201)

	entrar := func(nome, telefone string) string {
		t.Helper()
		link := ler(t, a.chamar(t, bia, "POST", raiz+"/convites", objeto{"papel": "cuidadora"}), 201)["link"].(string)
		inicio, codigo, _ := strings.Cut(link, "#")
		exigirIgual(t, "endereço do convite", inicio, origem+"/convite")
		situacao := ler(t, a.chamar(t, "", "POST", "/api/convites/consultar", objeto{"codigo": codigo}), 200)["situacao"]
		exigirIgual(t, "situação do convite", situacao, any("valido"))
		token := ler(t, a.chamar(t, "", "POST", "/api/convites/usar", objeto{
			"codigo": codigo, "nome": nome, "telefone": telefone, "senha": senha, "aceito_termo": true,
		}), 201)["token"].(string)
		segredos = append(segredos, codigo, token)
		return token
	}
	ana, celia := entrar("Ana Fictícia", foneDaAna), entrar("Célia Fictícia", foneDaCelia)
	segredos = append(segredos, bia)
	for i, token := range []string{bia, ana, celia} {
		ler(t, a.chamar(t, token, "PUT", "/api/dispositivos/"+uuid.NewString(),
			objeto{"token": "token-de-push-" + strconv.Itoa(i), "plataforma": "android"}), 204)
	}
	ler(t, a.chamar(t, ana, "POST", raiz+"/plantao/assumir", nil), 201)

	saldo := func(quer string) {
		t.Helper()
		exigirIgual(t, "saldo", ler(t, a.chamar(t, bia, "GET", ficha, nil), 200)["saldo"], any(quer))
	}
	doses := itens(ler(t, a.chamar(t, ana, "GET", raiz+"/doses", nil), 200), "doses")
	if len(doses) != 1 || doses[0]["situacao"] != "pendente" || doses[0]["quantidade"] != "1.5" {
		t.Fatalf("doses = %v", doses)
	}
	dar := func(token string) objeto {
		t.Helper()
		return ler(t, a.chamar(t, token, "POST", raiz+"/doses", objeto{
			"id": uuid.NewString(), "prescricao_id": prescricao, "prevista_para": doses[0]["prevista_para"],
			"ocorrido_em": texto(time.Now()), "resultado": "dada", "origem": "na_hora", "confirmacoes": []string{},
		}), 201)
	}
	saldo("60")
	primeira := dar(ana)
	exigirIgual(t, "conflito da primeira", primeira["conflito"], nil)
	saldo("58.5")
	segunda := dar(celia)
	exigirIgual(t, "conflito da segunda", segunda["conflito"].(objeto)["com"], primeira["id"])
	saldo("58.5")

	resumoDasDoses := func() objeto {
		t.Helper()
		return ler(t, a.chamar(t, bia, "GET", raiz+"/resumo", nil), 200)["doses"].(objeto)
	}
	exigirIgual(t, "em conflito", resumoDasDoses()["em_conflito"], any(1.0))
	resolver := raiz + "/doses/" + segunda["id"].(string) + "/resolver"
	ler(t, a.chamar(t, celia, "POST", resolver, objeto{"resposta": "mesma_dose"}), 403) // fora do plantão
	resolvida := ler(t, a.chamar(t, bia, "POST", resolver, objeto{"resposta": "mesma_dose"}), 200)
	exigirIgual(t, "resolução", resolvida["conflito"].(objeto)["resolucao"], any("mesma_dose"))
	saldo("58.5")

	registrar := func(token, tipo, nota string, dados objeto) string {
		t.Helper()
		return ler(t, a.chamar(t, token, "POST", raiz+"/registros", objeto{
			"id": uuid.NewString(), "tipo": tipo, "ocorrido_em": texto(time.Now()), "dados": dados, "texto": nota,
		}), 201)["id"].(string)
	}
	almoco := registrar(ana, "refeicao", "Comeu pouco", objeto{"refeicao": "almoco", "comeu": "pouco"})
	diario := registrar(celia, "diario", "Dia tranquilo", objeto{"como_passou": "bem"})

	vistos := map[any]objeto{}
	for _, r := range itens(ler(t, a.chamar(t, bia, "GET", raiz+"/registros", nil), 200), "itens") {
		vistos[r["id"]] = r
	}
	if len(vistos) != 4 || vistos[almoco] == nil || vistos[diario] == nil || vistos[primeira["id"]]["anulacao"] != nil ||
		vistos[segunda["id"]]["anulacao"] == nil {
		t.Fatalf("linha do tempo = %v", vistos)
	}
	exigirIgual(t, "doses do resumo", resumoDasDoses(), objeto{
		"previstas": 1.0, "dadas": 1.0, "recusadas": 0.0, "nao_dadas": 0.0, "atrasadas": 0.0, "em_conflito": 0.0,
	})
	resumo := ler(t, a.chamar(t, bia, "GET", raiz+"/resumo", nil), 200)
	if len(itens(resumo, "refeicoes")) != 1 || len(itens(resumo, "diarios")) != 1 {
		t.Fatalf("resumo = %v", resumo)
	}
	return segredos
}

func TestUmDia(t *testing.T) { umDia(t, novaAPI(t)) }

func TestLogLimpo(t *testing.T) {
	a := novaAPI(t)
	segredos := umDia(t, a)

	// O agendador e o push, com sucesso e com falha.
	emissor := &push.Falso{}
	emissor.Programar(errors.New("push: provedor fora"))
	if err := agendador.Novo(a.pool, emissor, time.Now).Passo(t.Context()); err != nil {
		t.Fatal(err)
	}
	if enviados, err := aviso.Despachar(t.Context(), a.pool, emissor); err != nil || enviados == 0 {
		t.Fatalf("despacho = %d, %v", enviados, err)
	}
	// Os erros: senha errada, JSON quebrado, caminho sem rota e falha do banco.
	ler(t, a.chamar(t, "", "POST", "/api/sessoes", objeto{"telefone": "+5500911110001", "senha": "Losartana-errada"}), 401)
	ler(t, a.chamar(t, "", "POST", "/api/sessoes", objeto{"Losartana": "Ana"}), 422)
	ler(t, a.chamar(t, "", "GET", "/api/Losartana/Ana?nome=Bia", nil), 404)
	c := a.novoCenario(t)
	// O texto deste erro traz o conteúdo do registro.
	a.executar(t, `CREATE FUNCTION defeito() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'recusado: %', NEW.texto; END $$`)
	a.executar(t, `CREATE TRIGGER defeito BEFORE INSERT ON registros FOR EACH ROW EXECUTE FUNCTION defeito()`)
	ler(t, a.chamar(t, a.sessao(t, c.Responsavel), "POST", "/api/pacientes/"+c.Paciente.String()+"/registros", objeto{
		"id": uuid.NewString(), "tipo": "diario", "ocorrido_em": texto(time.Now()), "dados": objeto{"como_passou": "bem"}, "texto": "Ana recusou a Losartana",
	}), 500)

	log := a.log.String()
	for _, esperado := range []string{"/doses/{registro}/resolver", "aviso_nao_enviado", "erro_interno", "P0001", "sem_rota"} {
		if !strings.Contains(log, esperado) {
			t.Errorf("o log não tem %q: o teste não exercitou esse caminho", esperado)
		}
	}
	for _, segredo := range segredos {
		if strings.Contains(strings.ToLower(log), strings.ToLower(segredo)) {
			t.Errorf("o log leva %q", segredo)
		}
	}
}

// O JSON de Registro existe em três pacotes. Este teste segura os três iguais.
func TestRegistroIgual(t *testing.T) {
	a := novaAPI(t)
	c := a.novoCenario(t)
	raiz := "/api/pacientes/" + c.Paciente.String()
	responsavel, cuidadora := a.sessao(t, c.Responsavel), a.sessao(t, c.Cuidadoras[2])
	// O turno que termina na troca cobre as doses do cenário.
	a.executar(t, `INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, $3)`,
		c.Paciente, c.Cuidadoras[0], time.Now().Add(-23*time.Hour))

	// Uma dose com todo campo preenchido, uma recusa, um conflito aberto e um resolvido.
	hoje := time.Now().In(saoPaulo(t))
	dar := func(outros objeto) string {
		t.Helper()
		corpo := corpos["POST "+doPaciente+"/doses"](c).(objeto)
		corpo["ocorrido_em"] = texto(hoje.Add(-time.Minute))
		for k, v := range outros {
			corpo[k] = v
		}
		return ler(t, a.chamar(t, responsavel, "POST", raiz+"/doses", corpo), 201)["id"].(string)
	}
	resolver := func(id, resposta string) {
		t.Helper()
		ler(t, a.chamar(t, responsavel, "POST", raiz+"/doses/"+id+"/resolver", objeto{"resposta": resposta}), 200)
	}
	aberto := dar(objeto{"texto": "Tomou com água", "local_aplicacao": "Braço"})
	resolvido, anulado := dar(nil), dar(nil)
	recusado := dar(objeto{"resultado": "recusada", "motivo": "Estava com enjoo"})
	resolver(resolvido, "dose_a_mais")
	resolver(anulado, "mesma_dose")
	refeicoes := []string{}
	for _, comeu := range []string{"tudo", "nada"} {
		id := uuid.NewString()
		ler(t, a.chamar(t, responsavel, "POST", raiz+"/registros", objeto{
			"id": id, "tipo": "refeicao", "ocorrido_em": texto(hoje.Add(-time.Minute)), "dados": objeto{"refeicao": "almoco", "comeu": comeu},
		}), 201)
		refeicoes = append(refeicoes, id)
	}

	porID := func(lista []objeto) map[string]objeto {
		saida := map[string]objeto{}
		for _, r := range lista {
			saida[r["id"].(string)] = r
		}
		return saida
	}
	daLinha := porID(itens(ler(t, a.chamar(t, responsavel, "GET", raiz+"/registros", nil), 200), "itens"))
	assumido := ler(t, a.chamar(t, cuidadora, "POST", raiz+"/plantao/assumir", nil), 201)
	doPlantao := porID(itens(assumido["turno_anterior"].(objeto), "registros"))
	daDose := map[string]objeto{}
	dia := c.prevista.Format(time.DateOnly)
	for _, d := range itens(ler(t, a.chamar(t, responsavel, "GET", raiz+"/doses?dia="+dia, nil), 200), "doses") {
		for id, r := range porID(itens(d, "registros")) {
			daDose[id] = r
		}
	}

	comparar := func(outro string, lista map[string]objeto, ids ...string) {
		t.Helper()
		for _, id := range ids {
			if daLinha[id] == nil || !reflect.DeepEqual(lista[id], daLinha[id]) {
				t.Errorf("%s = %v\nregistro = %v", outro, lista[id], daLinha[id])
			}
		}
	}
	comparar("dose", daDose, aberto, resolvido, recusado, anulado)
	comparar("plantao", doPlantao, append(refeicoes, aberto, resolvido, recusado)...) // a anulada não entra no turno
	if daLinha[refeicoes[0]]["divergente"] != true || daLinha[anulado]["anulacao"] == nil || daLinha[resolvido]["conflito"] == nil {
		t.Error("o cenário não cobre divergência, anulação e conflito")
	}
}

func TestErroDoRoteador(t *testing.T) {
	a := novaAPI(t)
	exigirCorpo(t, a.chamar(t, "", "GET", "/api/nada", nil), http.StatusNotFound, naoAchado)
	exigirCorpo(t, a.chamar(t, "", "GET", "/", nil), http.StatusNotFound, naoAchado)
	w := a.chamar(t, "", "PATCH", "/api/dispositivos/1", nil)
	corpo := ler(t, w, http.StatusMethodNotAllowed)
	exigirIgual(t, "corpo do 405", corpo, objeto{"codigo": "metodo_invalido", "mensagem": "Método inválido.", "detalhe": ""})
	exigirIgual(t, "Allow", w.Header().Get("Allow"), "DELETE, PUT")
	exigirIgual(t, "tipo", w.Header().Get("Content-Type"), "application/json")
}

func TestSaude(t *testing.T) {
	a := novaAPI(t)
	exigirCorpo(t, a.chamar(t, "", "GET", "/api/saude", nil), http.StatusOK, `{"situacao":"ok"}`)
	a.pool.Close()
	exigirCorpo(t, a.chamar(t, "", "GET", "/api/saude", nil), http.StatusInternalServerError,
		`{"codigo":"erro_interno","mensagem":"Erro interno.","detalhe":""}`)
}

// esperar repete a condição até ela valer.
func esperar(t *testing.T, o string, condicao func() bool) {
	t.Helper()
	for fim := time.Now().Add(prazoDaEspera); time.Now().Before(fim); time.Sleep(10 * time.Millisecond) {
		if condicao() {
			return
		}
	}
	t.Fatalf("não ocorreu no prazo: %s", o)
}

// subir executa o Servir num banco de teste e devolve o endereço e o resultado dele.
func subir(t *testing.T, ctx context.Context, pool *pgxpool.Pool, saida *registroDeLog, logger *slog.Logger) (string, <-chan error) {
	t.Helper()
	fim := make(chan error, 1)
	cfg := config.Config{URLBanco: pool.Config().ConnString(), Porta: "0", URLPublica: origem, CookieSeguro: true}
	go func() { fim <- Servir(ctx, cfg, logger) }()
	porta := regexp.MustCompile(`msg=api_no_ar porta=(\d+)`)
	esperar(t, "a API no ar", func() bool {
		select {
		case err := <-fim:
			t.Fatalf("o Servir voltou: %v", err)
		default:
		}
		return porta.MatchString(saida.String())
	})
	return "127.0.0.1:" + porta.FindStringSubmatch(saida.String())[1], fim
}

func receber(t *testing.T, o string, canal <-chan error) error {
	t.Helper()
	select {
	case err := <-canal:
		return err
	case <-time.After(prazoDaEspera):
		t.Fatalf("não terminou no prazo: %s", o)
		return nil
	}
}

func TestSemCredencialFCM(t *testing.T) {
	pool := testebanco.Novo(t)
	saida, logger := novoLog(t)
	ctx, parar := context.WithCancel(t.Context())
	defer parar()
	endereco, fim := subir(t, ctx, pool, saida, logger)

	resposta, err := http.Get("http://" + endereco + "/api/saude")
	if err != nil {
		t.Fatal(err)
	}
	defer resposta.Body.Close()
	exigirIgual(t, "saúde", resposta.StatusCode, http.StatusOK)
	if log := saida.String(); !strings.Contains(log, "level=WARN msg=push_desligado") {
		t.Errorf("falta o aviso no log: %s", log)
	}
	emissor, err := emissorDe(ctx, "", logger)
	if _, mudo := emissor.(push.Mudo); !mudo || err != nil {
		t.Errorf("emissor = %T, %v", emissor, err)
	}
	var itens int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM catalogo_medicamentos`).Scan(&itens); err != nil || itens == 0 {
		t.Errorf("catálogo = %d, %v", itens, err)
	}
	parar()
	if err := receber(t, "a parada", fim); err != nil {
		t.Error(err)
	}
}

// O pedido em curso termina depois do sinal, e a porta já não aceita outro.
func TestParadaTerminaOPedido(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	saida, logger := novoLog(t)
	ctx, parar := context.WithCancel(t.Context())
	defer parar()
	endereco, fim := subir(t, ctx, pool, saida, logger)
	token := api{pool: pool}.sessao(t, f.Responsavel)

	trava, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer trava.Rollback(context.Background())
	if _, err := trava.Exec(t.Context(), `LOCK TABLE movimentos_estoque IN ACCESS EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	status := make(chan int, 1)
	go func() { status <- exportar(endereco, f.Paciente, token) }()
	esperar(t, "o pedido preso na trava", func() bool {
		var presos int
		// Fora da transação da trava, que veria sempre a mesma foto da atividade.
		err := pool.QueryRow(t.Context(), `SELECT count(*) FROM pg_stat_activity
			WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%DadosExportarMovimentos%'`).Scan(&presos)
		return err == nil && presos == 1
	})

	parar()
	esperar(t, "a porta fechada", func() bool {
		conexao, err := net.Dial("tcp", endereco)
		if err == nil {
			conexao.Close()
		}
		return err != nil
	})
	select {
	case err := <-fim:
		t.Fatalf("parou com um pedido em curso: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	if err := trava.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	exigirIgual(t, "pedido em curso", <-status, http.StatusOK)
	if err := receber(t, "a parada", fim); err != nil {
		t.Error(err)
	}
}

// exportar devolve o status, ou 0 quando a conexão cai antes do fim do corpo.
func exportar(endereco string, paciente uuid.UUID, token string) int {
	r, err := http.NewRequest("GET", "http://"+endereco+"/api/pacientes/"+paciente.String()+"/exportacao", nil)
	if err != nil {
		return 0
	}
	r.Header.Set("Authorization", "Bearer "+token)
	resposta, err := http.DefaultClient.Do(r)
	if err != nil {
		return 0
	}
	defer resposta.Body.Close()
	if _, err := io.Copy(io.Discard, resposta.Body); err != nil {
		return 0
	}
	return resposta.StatusCode
}

// A exportação demora mais que o prazo de escrita e chega inteira.
func TestExportacaoSemCorte(t *testing.T) {
	a := novaAPI(t)
	f := testebanco.Familia(t, a.pool)
	token := a.sessao(t, f.Responsavel)
	servidor := novoServidor(a.handler, slog.Default())
	for nome, prazo := range map[string]time.Duration{
		"cabeçalho": servidor.ReadHeaderTimeout, "leitura": servidor.ReadTimeout, "escrita": servidor.WriteTimeout, "parada": servidor.IdleTimeout,
	} {
		if prazo <= 0 {
			t.Errorf("servidor sem prazo de %s", nome)
		}
	}

	servidor.WriteTimeout = 200 * time.Millisecond
	ouvinte, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go servidor.Serve(ouvinte)
	defer servidor.Close()

	trava, err := a.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	soltar := sync.OnceFunc(func() { trava.Rollback(context.Background()) })
	defer soltar()
	if _, err := trava.Exec(t.Context(), `LOCK TABLE movimentos_estoque IN ACCESS EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	time.AfterFunc(600*time.Millisecond, soltar)
	exigirIgual(t, "exportação", exportar(ouvinte.Addr().String(), f.Paciente, token), http.StatusOK)
}

// A ordem da parada: pedidos, agendador e só então a volta, que fecha o pool.
func TestAtender(t *testing.T) {
	_, logger := novoLog(t)
	preparar := func(t *testing.T, handler http.Handler, plano func(context.Context), prazos parada) (string, context.CancelFunc, <-chan error) {
		t.Helper()
		ouvinte, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		ctx, parar := context.WithCancel(t.Context())
		t.Cleanup(parar)
		fim := make(chan error, 1)
		go func() { fim <- atender(ctx, novoServidor(handler, logger), ouvinte, plano, prazos) }()
		return "http://" + ouvinte.Addr().String(), parar, fim
	}
	ateParar := func(ctx context.Context) { <-ctx.Done() }

	t.Run("espera o agendador", func(t *testing.T) {
		parou := make(chan struct{})
		_, parar, fim := preparar(t, http.NotFoundHandler(), func(ctx context.Context) {
			<-ctx.Done()
			time.Sleep(200 * time.Millisecond)
			close(parou)
		}, prazosDaParada)
		parar()
		if err := receber(t, "a parada", fim); err != nil {
			t.Error(err)
		}
		select {
		case <-parou:
		default:
			t.Error("voltou antes de o agendador parar")
		}
	})
	t.Run("agendador preso não segura a parada", func(t *testing.T) {
		preso := make(chan struct{})
		defer close(preso)
		_, parar, fim := preparar(t, http.NotFoundHandler(), func(context.Context) { <-preso },
			parada{pedidos: 50 * time.Millisecond, agendador: 100 * time.Millisecond})
		parar()
		if err := receber(t, "a parada", fim); err == nil {
			t.Error("a parada forçada voltou sem erro")
		}
	})
	t.Run("pedido preso não segura a parada", func(t *testing.T) {
		chegou, cancelado := make(chan struct{}), make(chan struct{})
		endereco, parar, fim := preparar(t, http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			close(chegou)
			<-r.Context().Done()
			close(cancelado)
		}), ateParar, parada{pedidos: 100 * time.Millisecond, agendador: time.Second})
		go func() {
			if resposta, err := http.Get(endereco); err == nil {
				resposta.Body.Close()
			}
		}()
		<-chegou
		parar()
		if err := receber(t, "a parada", fim); err == nil {
			t.Error("a parada forçada voltou sem erro")
		}
		select {
		case <-cancelado:
		case <-time.After(prazoDaEspera):
			t.Error("o pedido cortado continuou")
		}
	})
	if total := prazosDaParada.agendador + prazoDoPool; prazosDaParada.pedidos >= prazosDaParada.agendador || total >= 10*time.Second {
		t.Errorf("a parada soma %s, e o Docker mata em 10 s", total)
	}
}

// O erro de subida cita a variável, nunca o valor.
func TestFalhaAoSubir(t *testing.T) {
	const segredo = "s3gr3d0"
	pool := testebanco.Novo(t)
	saida, logger := novoLog(t)
	ocupada, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatal(err)
	}
	defer ocupada.Close()
	invalida := filepath.Join(t.TempDir(), segredo+".json")
	if err := os.WriteFile(invalida, []byte(`{"private_key":"`+segredo+`"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	casos := []struct {
		nome, variavel string
		alterar        func(*config.Config)
	}{
		{"cookie seguro sem URL pública", "LILICA_URL_PUBLICA", func(c *config.Config) { c.URLPublica = "" }},
		{"URL pública sem esquema", "LILICA_URL_PUBLICA", func(c *config.Config) { c.URLPublica = segredo }},
		{"URL do banco ilegível", "DATABASE_URL", func(c *config.Config) { c.URLBanco = "postgres://lilica:" + segredo + "@%zz/x" }},
		{"banco fora", "DATABASE_URL", func(c *config.Config) { c.URLBanco = "postgres://lilica:" + segredo + "@127.0.0.1:1/" + segredo }},
		{"credencial ausente", "FCM_CREDENCIAL_ARQUIVO", func(c *config.Config) { c.ArquivoFCM = "/nada/" + segredo }},
		{"credencial inválida", "FCM_CREDENCIAL_ARQUIVO", func(c *config.Config) { c.ArquivoFCM = invalida }},
		{"porta inválida", "PORTA", func(c *config.Config) { c.Porta = segredo }},
		{"porta ocupada", "PORTA", func(c *config.Config) {
			c.Porta = strconv.Itoa(ocupada.Addr().(*net.TCPAddr).Port)
		}},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			cfg := config.Config{URLBanco: pool.Config().ConnString(), Porta: "0", URLPublica: origem, CookieSeguro: true}
			caso.alterar(&cfg)
			err := Servir(t.Context(), cfg, logger)
			if err == nil || !strings.Contains(err.Error(), caso.variavel) {
				t.Fatalf("erro = %v, quer o nome %s", err, caso.variavel)
			}
			if strings.Contains(err.Error()+saida.String(), segredo) {
				t.Errorf("o valor saiu: %v", err)
			}
		})
	}
	if err := conferirURLPublica(config.Config{}); err != nil {
		t.Errorf("sem cookie seguro, a URL pública é opcional: %v", err)
	}
}

func TestSemDado(t *testing.T) {
	pool := testebanco.Novo(t)
	if err := SemDado(comando.ErrContaInexistente); err != comando.ErrContaInexistente {
		t.Errorf("erro de texto fixo virou %v", err)
	}
	_, doBanco := pool.Exec(t.Context(), `SELECT 'Losartana'::uuid`)
	if obtido := SemDado(fmt.Errorf("gravar: %w", doBanco)).Error(); obtido != "falha inesperada: sqlstate 22P02" {
		t.Errorf("erro do banco = %q", obtido)
	}
}
