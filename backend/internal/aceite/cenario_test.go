// Package aceite cobre o contrato de parar de usar pelo HTTP, com o servidor montado
// e o banco de teste. Cada teste cobra um RF e falha pela regra que ele cobra.
package aceite

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
	_ "time/tzdata"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/agendador"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/montagem"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

const (
	origem        = "https://lilica.example"
	motivo        = "O médico mandou parar"
	nomeRemedio   = "Remédio Fictício"
	senhaFicticia = "senha-ficticia-7319"
)

// tiposDeDose são os avisos que a dose sem registro gera.
var tiposDeDose = []string{"lembrete_dose", "dose_atrasada", "dose_sem_registro"}

type objeto = map[string]any

// ambiente é uma família fictícia, o servidor montado e um relógio do paciente.
type ambiente struct {
	t         *testing.T
	pool      *pgxpool.Pool
	h         http.Handler
	emissor   *push.Falso
	f         testebanco.FamiliaFicticia
	resp      string // token do responsável
	cuidadora string // token da primeira cuidadora
	aparelhos map[uuid.UUID]string
	agora     time.Time // o instante do teste, no fuso do paciente
	fuso      *time.Location
}

// novoAmbiente grava a família, põe o fuso do paciente perto do meio-dia e monta o servidor.
func novoAmbiente(t *testing.T) *ambiente {
	t.Helper()
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	agora := time.Now()
	fuso := fusoAoMeioDia(t, agora)
	a := &ambiente{
		t: t, pool: pool, f: f, emissor: &push.Falso{}, aparelhos: map[uuid.UUID]string{},
		agora: agora.In(fuso), fuso: fuso,
	}
	a.h = montagem.Servidor(montagem.Dependencias{
		Pool:       pool,
		Contas:     conta.Novo(pool, config.Config{URLPublica: origem, CookieSeguro: true}),
		URLPublica: origem,
		Logger:     slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	a.exec(`UPDATE pacientes SET fuso = $1 WHERE id = $2`, fuso.String(), f.Paciente)
	a.resp = a.entrar(f.Responsavel)
	a.cuidadora = a.entrar(f.Cuidadoras[0])
	return a
}

// fusoAoMeioDia escolhe um fuso fixo em que a hora local de agora cai perto do meio-dia.
// Assim os horários relativos não cruzam a virada do dia.
func fusoAoMeioDia(t *testing.T, agora time.Time) *time.Location {
	t.Helper()
	deslocamento := ((12-agora.UTC().Hour())%24 + 24) % 24
	if deslocamento > 12 {
		deslocamento -= 24
	}
	nome := "Etc/GMT"
	if deslocamento > 0 {
		nome = fmt.Sprintf("Etc/GMT-%d", deslocamento)
	} else if deslocamento < 0 {
		nome = fmt.Sprintf("Etc/GMT+%d", -deslocamento)
	}
	fuso, err := time.LoadLocation(nome)
	if err != nil {
		t.Fatal(err)
	}
	return fuso
}

// no devolve o horário hora:minuto, dias a partir de hoje, no fuso do paciente.
func (a *ambiente) no(dias, hora, minuto int) time.Time {
	y, m, d := a.agora.Date()
	return time.Date(y, m, d+dias, hora, minuto, 0, 0, a.fuso)
}

func (a *ambiente) hoje() string { return a.dia(a.agora) }

func (a *ambiente) dia(instante time.Time) string {
	return instante.In(a.fuso).Format(time.DateOnly)
}

func instante(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func (a *ambiente) exec(sql string, args ...any) {
	a.t.Helper()
	if _, err := a.pool.Exec(context.Background(), sql, args...); err != nil {
		a.t.Fatal(err)
	}
}

func (a *ambiente) conta(sql string, args ...any) int {
	a.t.Helper()
	var n int
	if err := a.pool.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		a.t.Fatal(err)
	}
	return n
}

// novoRemedio grava um remédio em uso, sem prescrição.
func (a *ambiente) novoRemedio(nome string) uuid.UUID {
	a.t.Helper()
	id := uuid.New()
	a.exec(`INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, $3, 'comprimido', 'oral', 30, false, 10)`, id, a.f.Paciente, nome)
	return id
}

// prescrever grava uma prescrição fixa criada há uma semana, com os horários dados. A dose de
// depois da parada nasce pela rota, com criarPrescricao: a regra compara `criada_em` com a parada.
func (a *ambiente) prescrever(remedio uuid.UUID, horarios ...string) uuid.UUID {
	a.t.Helper()
	id := uuid.New()
	a.exec(`INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, autor_id, criada_em)
		VALUES ($1, $2, $3, $1, 'fixa', 1, $4, $5::date, $6, $7)`,
		id, a.f.Paciente, remedio, horarios, a.no(-7, 0, 0).Format(time.DateOnly), a.f.Responsavel, a.no(-7, 0, 0))
	return id
}

// gravarParada põe a parada direto no banco, como a etapa 1, e encerra as prescrições em vigor.
func (a *ambiente) gravarParada(remedio uuid.UUID, parado time.Time) uuid.UUID {
	a.t.Helper()
	id := uuid.New()
	a.exec(`INSERT INTO paradas (id, paciente_id, remedio_id, autor_id, motivo, parado_em)
		VALUES ($1, $2, $3, $4, $5, $6)`, id, a.f.Paciente, remedio, a.f.Responsavel, motivo, parado)
	a.exec(`UPDATE prescricoes SET encerrada_em = $1, parada_id = $2
		WHERE remedio_id = $3 AND encerrada_em IS NULL`, parado, id, remedio)
	return id
}

// voltarParada fecha a parada no banco. Com desfeita, reabre as prescrições que ela encerrou.
func (a *ambiente) voltarParada(parada uuid.UUID, voltou time.Time, desfeita bool) {
	a.t.Helper()
	if desfeita {
		a.exec(`UPDATE prescricoes SET encerrada_em = NULL, parada_id = NULL WHERE parada_id = $1`, parada)
	}
	a.exec(`UPDATE paradas SET voltou_em = $2, voltou_por = $3, desfeita = $4 WHERE id = $1`,
		parada, voltou, a.f.Responsavel, desfeita)
}

// entrar cria a sessão e o aparelho de um usuário, e devolve o token do pedido.
func (a *ambiente) entrar(usuario uuid.UUID) string {
	a.t.Helper()
	token := uuid.NewString()
	sessao := uuid.New()
	a.exec(`INSERT INTO sessoes (id, usuario_id, token_hash, expira_em) VALUES ($1, $2, $3, now() + interval '1 day')`,
		sessao, usuario, credencial.HashDoToken(token))
	aparelho := "token-" + uuid.NewString()
	a.exec(`INSERT INTO dispositivos (id, usuario_id, sessao_id, token, plataforma) VALUES ($1, $2, $3, $4, 'android')`,
		uuid.New(), usuario, sessao, aparelho)
	a.aparelhos[usuario] = aparelho
	return token
}

// chamar faz o pedido como o app: com a sessão e o cabeçalho do cliente.
func (a *ambiente) chamar(token, metodo, caminho string, corpo any) *httptest.ResponseRecorder {
	a.t.Helper()
	var bruto []byte
	if corpo != nil {
		var err error
		if bruto, err = json.Marshal(corpo); err != nil {
			a.t.Fatal(err)
		}
	}
	r := httptest.NewRequest(metodo, caminho, bytes.NewReader(bruto))
	r.Header.Set("X-Lilica-Cliente", "android")
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	a.h.ServeHTTP(w, r)
	return w
}

func (a *ambiente) caminho(sufixo string) string {
	return "/api/pacientes/" + a.f.Paciente.String() + sufixo
}

func (a *ambiente) emRemedio(remedio uuid.UUID, sufixo string) string {
	return a.caminho("/remedios/" + remedio.String() + sufixo)
}

// parar envia a parada pela rota da etapa 2.
func (a *ambiente) parar(token string, remedio, id uuid.UUID, corpo objeto) *httptest.ResponseRecorder {
	a.t.Helper()
	return a.chamar(token, http.MethodPost, a.emRemedio(remedio, "/paradas"), corpo)
}

// desfazer envia o desfazer da parada.
func (a *ambiente) desfazer(token string, remedio, parada uuid.UUID, corpo objeto) *httptest.ResponseRecorder {
	a.t.Helper()
	return a.chamar(token, http.MethodPost, a.emRemedio(remedio, "/paradas/"+parada.String()+"/desfazer"), corpo)
}

// criarPrescricao envia a prescrição nova, ou a volta com dose nova quando o corpo traz `parada`.
func (a *ambiente) criarPrescricao(token string, remedio uuid.UUID, corpo objeto) *httptest.ResponseRecorder {
	a.t.Helper()
	return a.chamar(token, http.MethodPost, a.emRemedio(remedio, "/prescricoes"), corpo)
}

// novaFixa é o corpo de uma prescrição fixa com os horários dados.
func novaFixa(horarios ...string) objeto {
	return objeto{"id": uuid.NewString(), "tipo": "fixa", "quantidade": "1", "horarios": horarios}
}

func (a *ambiente) ficha(token string, remedio uuid.UUID) objeto {
	a.t.Helper()
	return a.resposta(a.chamar(token, http.MethodGet, a.emRemedio(remedio, ""), nil), http.StatusOK)
}

// doses devolve a lista de doses do dia, como o app de Hoje.
func (a *ambiente) doses(token, dia string) []objeto {
	a.t.Helper()
	corpo := a.resposta(a.chamar(token, http.MethodGet, a.caminho("/doses?dia="+dia), nil), http.StatusOK)
	return lista(corpo, "doses")
}

// registrar envia um relato de dose. Os campos extras entram no corpo, como `confirmacoes`.
func (a *ambiente) registrar(token string, prescricao uuid.UUID, previsto, ocorrido time.Time,
	resultado, origem string, extra objeto) *httptest.ResponseRecorder {
	a.t.Helper()
	corpo := objeto{
		"id": uuid.NewString(), "prescricao_id": prescricao.String(), "prevista_para": instante(previsto),
		"ocorrido_em": instante(ocorrido), "resultado": resultado, "origem": origem, "confirmacoes": []string{},
	}
	for k, v := range extra {
		corpo[k] = v
	}
	return a.chamar(token, http.MethodPost, a.caminho("/doses"), corpo)
}

// registroDe devolve o relato da dose da prescrição com o conflito, ou o primeiro relato.
func (a *ambiente) registroDe(prescricao uuid.UUID, comConflito bool) uuid.UUID {
	a.t.Helper()
	var id uuid.UUID
	sql := `SELECT id FROM registros WHERE prescricao_id = $1 ORDER BY gravado_em LIMIT 1`
	if comConflito {
		sql = `SELECT id FROM registros WHERE prescricao_id = $1 AND conflito_com IS NOT NULL LIMIT 1`
	}
	if err := a.pool.QueryRow(context.Background(), sql, prescricao).Scan(&id); err != nil {
		a.t.Fatal(err)
	}
	return id
}

// resposta exige o status e devolve o corpo. Com status errado, a falha mostra o corpo do servidor.
func (a *ambiente) resposta(w *httptest.ResponseRecorder, status int) objeto {
	a.t.Helper()
	if w.Code != status {
		a.t.Fatalf("status = %d %s, quer %d", w.Code, strings.TrimSpace(w.Body.String()), status)
	}
	var corpo objeto
	if w.Body.Len() > 0 {
		if err := json.Unmarshal(w.Body.Bytes(), &corpo); err != nil {
			a.t.Fatal(err)
		}
	}
	return corpo
}

// aceita exige 200 ou 201, que são as respostas de gravação.
func (a *ambiente) aceita(w *httptest.ResponseRecorder) objeto {
	a.t.Helper()
	if w.Code != http.StatusOK && w.Code != http.StatusCreated {
		a.t.Fatalf("status = %d %s, quer 200 ou 201", w.Code, strings.TrimSpace(w.Body.String()))
	}
	var corpo objeto
	if w.Body.Len() > 0 {
		if err := json.Unmarshal(w.Body.Bytes(), &corpo); err != nil {
			a.t.Fatal(err)
		}
	}
	return corpo
}

// erro exige o status e o código de erro da API.
func (a *ambiente) erro(w *httptest.ResponseRecorder, status int, codigo string) objeto {
	a.t.Helper()
	corpo := a.resposta(w, status)
	if corpo["codigo"] != codigo {
		a.t.Fatalf("codigo = %v, quer %s, corpo %s", corpo["codigo"], codigo, strings.TrimSpace(w.Body.String()))
	}
	return corpo
}

// avisos conta os avisos enfileirados dos tipos dados, para o paciente.
func (a *ambiente) avisos(tipos ...string) int {
	a.t.Helper()
	return a.conta(`SELECT count(*) FROM notificacoes WHERE paciente_id = $1 AND tipo = ANY($2)`, a.f.Paciente, tipos)
}

// passar roda uma volta do agendador no instante dado.
func (a *ambiente) passar(em time.Time) {
	a.t.Helper()
	ag := agendador.Novo(a.pool, a.emissor, func() time.Time { return em })
	if err := ag.Passo(context.Background()); err != nil {
		a.t.Fatalf("passo do agendador: %v", err)
	}
}

// despachar envia a fila e devolve os envios feitos ao emissor de teste.
func (a *ambiente) despachar() []push.Envio {
	a.t.Helper()
	if _, err := aviso.Despachar(context.Background(), a.pool, a.emissor); err != nil {
		a.t.Fatal(err)
	}
	return a.emissor.Envios()
}

// emParalelo roda os pedidos ao mesmo tempo e devolve as respostas na mesma ordem.
func emParalelo(pedidos ...func() *httptest.ResponseRecorder) []*httptest.ResponseRecorder {
	saida := make([]*httptest.ResponseRecorder, len(pedidos))
	var espera sync.WaitGroup
	for i, pedido := range pedidos {
		espera.Go(func() { saida[i] = pedido() })
	}
	espera.Wait()
	return saida
}

// lista lê uma lista de objetos do corpo.
func lista(corpo objeto, chave string) []objeto {
	brutos, _ := corpo[chave].([]any)
	saida := make([]objeto, 0, len(brutos))
	for _, bruto := range brutos {
		if item, ok := bruto.(objeto); ok {
			saida = append(saida, item)
		}
	}
	return saida
}

// doDoRemedio separa as doses de um remédio.
func doDoRemedio(doses []objeto, remedio uuid.UUID) []objeto {
	var saida []objeto
	for _, d := range doses {
		if d["remedio_id"] == remedio.String() {
			saida = append(saida, d)
		}
	}
	return saida
}

// doseNo devolve a dose com o horário dado, ou nil.
func doseNo(doses []objeto, quando time.Time) objeto {
	for _, d := range doses {
		if d["prevista_para"] == instante(quando) {
			return d
		}
	}
	return nil
}

// comSituacao diz se a dose do horário está na situação dada.
func comSituacao(doses []objeto, quando time.Time, situacao string) bool {
	for _, d := range doses {
		if d["prevista_para"] == instante(quando) && d["situacao"] == situacao {
			return true
		}
	}
	return false
}

// contemPrevista diz se a lista de doses traz o horário.
func contemPrevista(doses []objeto, quando time.Time) bool {
	return doseNo(doses, quando) != nil
}
