package convite

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	origemTeste   = "https://lilica.example"
	telefoneNovo  = "+5500000000000"
	senhaTeste    = "senha-ficticia"
	senhaNova     = "outra-ficticia"
	inicioDoLink  = origemTeste + "/convite#"
	corpoInvalido = "entrada_invalida"
)

// ambiente é a API com as rotas de conta e de convite atrás do acesso de verdade.
type ambiente struct {
	t       *testing.T
	pool    *pgxpool.Pool
	api     http.Handler
	log     *bytes.Buffer
	familia testebanco.FamiliaFicticia
}

func novoAmbiente(t *testing.T) *ambiente {
	t.Helper()
	pool := testebanco.Novo(t)
	contas := conta.Novo(pool, config.Config{URLPublica: origemTeste, CookieSeguro: true})
	mux := http.NewServeMux()
	for _, rota := range append(contas.Rotas(), Rotas(pool, contas, origemTeste+"/")...) {
		handler := acesso.Proteger(pool, rota)
		if !rota.Publica {
			handler = contas.Autenticar(handler)
		}
		mux.Handle(rota.Metodo+" "+rota.Padrao, handler)
	}
	registro := &bytes.Buffer{}
	return &ambiente{
		t: t, pool: pool, log: registro, familia: testebanco.Familia(t, pool),
		api: web.Registrar(slog.New(slog.NewJSONHandler(registro, nil)), mux),
	}
}

func (a *ambiente) executar(sql string, args ...any) {
	a.t.Helper()
	if _, err := a.pool.Exec(context.Background(), sql, args...); err != nil {
		a.t.Fatal(err)
	}
}

func (a *ambiente) contar(sql string, args ...any) (total int) {
	a.t.Helper()
	if err := a.pool.QueryRow(context.Background(), sql, args...).Scan(&total); err != nil {
		a.t.Fatal(err)
	}
	return total
}

func (a *ambiente) sessao(usuario uuid.UUID) string {
	a.t.Helper()
	token := uuid.NewString()
	a.executar(`INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	return token
}

// darSenha faz a conta fictícia aceitar login e devolve o telefone dela.
func (a *ambiente) darSenha(usuario uuid.UUID, senha string) (telefone string) {
	a.t.Helper()
	hash, err := credencial.GerarHash(senha)
	if err != nil {
		a.t.Fatal(err)
	}
	err = a.pool.QueryRow(context.Background(),
		`UPDATE usuarios SET senha_hash = $2 WHERE id = $1 RETURNING telefone`, usuario, hash).Scan(&telefone)
	if err != nil {
		a.t.Fatal(err)
	}
	return telefone
}

type corpo map[string]any

func (a *ambiente) pedir(metodo, caminho, token string, c corpo, cabecalhos ...string) *httptest.ResponseRecorder {
	bruto, _ := json.Marshal(c)
	r := httptest.NewRequest(metodo, caminho, bytes.NewReader(bruto))
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	for i := 0; i+1 < len(cabecalhos); i += 2 {
		r.Header.Set(cabecalhos[i], cabecalhos[i+1])
	}
	w := httptest.NewRecorder()
	a.api.ServeHTTP(w, r)
	return w
}

func (a *ambiente) usar(c corpo, cabecalhos ...string) *httptest.ResponseRecorder {
	return a.pedir("POST", "/api/convites/usar", "", c, cabecalhos...)
}

func (a *ambiente) entrar(telefone, senha string) *httptest.ResponseRecorder {
	return a.pedir("POST", "/api/sessoes", "", corpo{"telefone": telefone, "senha": senha})
}

func (a *ambiente) pedirConvite(autor uuid.UUID, papel string) *httptest.ResponseRecorder {
	return a.pedir("POST", "/api/pacientes/"+a.familia.Paciente.String()+"/convites", a.sessao(autor), corpo{"papel": papel})
}

func (a *ambiente) pedirRedefinicao(autor uuid.UUID, destino string) *httptest.ResponseRecorder {
	return a.pedir("POST", "/api/pacientes/"+a.familia.Paciente.String()+"/equipe/"+destino+"/redefinicao", a.sessao(autor), nil)
}

// codigoDe tira o código do link de uma criação que deu certo.
func (a *ambiente) codigoDe(w *httptest.ResponseRecorder) string {
	a.t.Helper()
	exigir(a.t, w, http.StatusCreated, "", "")
	var resposta struct {
		Link string `json:"link"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resposta); err != nil {
		a.t.Fatal(err)
	}
	codigo, ok := strings.CutPrefix(resposta.Link, inicioDoLink)
	if !ok || codigo == "" {
		a.t.Fatal("o link não tem a forma /convite#codigo")
	}
	return codigo
}

func (a *ambiente) codigoDeEntrada() string {
	a.t.Helper()
	return a.codigoDe(a.pedirConvite(a.familia.Responsavel, "cuidadora"))
}

func (a *ambiente) codigoDeRedefinicao(destino uuid.UUID) string {
	a.t.Helper()
	return a.codigoDe(a.pedirRedefinicao(a.familia.Responsavel, destino.String()))
}

func (a *ambiente) exigirSituacao(codigo, quero string) {
	a.t.Helper()
	w := a.pedir("POST", "/api/convites/consultar", "", corpo{"codigo": codigo})
	if w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != quero {
		a.t.Fatalf("consulta: %d %s, quero 200 %s", w.Code, w.Body, quero)
	}
}

func (a *ambiente) exigirSemUso() {
	a.t.Helper()
	if n := a.contar(`SELECT count(*) FROM convites WHERE usado_em IS NOT NULL`); n != 0 {
		a.t.Fatalf("%d convites usados, quero 0", n)
	}
}

func deEntrada(codigo, telefone string) corpo {
	return corpo{"codigo": codigo, "nome": "Célia Fictícia", "telefone": telefone, "senha": senhaTeste}
}

func exigir(t *testing.T, w *httptest.ResponseRecorder, status int, codigo, detalhe string) {
	t.Helper()
	var erro struct {
		Codigo  string `json:"codigo"`
		Detalhe string `json:"detalhe"`
	}
	if codigo != "" {
		if err := json.Unmarshal(w.Body.Bytes(), &erro); err != nil {
			t.Fatalf("corpo não é JSON: %q", w.Body)
		}
	}
	if w.Code != status || erro.Codigo != codigo || erro.Detalhe != detalhe {
		t.Fatalf("veio %d %q %q, quero %d %q %q", w.Code, erro.Codigo, erro.Detalhe, status, codigo, detalhe)
	}
}

// RF-26: o convite de entrada cria a conta, o vínculo com o papel e a sessão.
func TestEntrada(t *testing.T) {
	a := novoAmbiente(t)
	codigo := a.codigoDeEntrada()
	a.exigirSituacao(codigo, `{"tipo":"entrada","situacao":"valido"}`)
	pedido := deEntrada(codigo, "(00) 00000-0000")
	pedido["aceito_termo"] = true
	pedido["aparelho"] = "Celular"
	w := a.usar(pedido, "X-Lilica-Cliente", "android")
	exigir(t, w, http.StatusCreated, "", "")
	var aberta struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &aberta); err != nil || aberta.Token == "" {
		t.Fatal("o app não recebeu o token da sessão")
	}
	eu := a.pedir("GET", "/api/eu", aberta.Token, nil)
	exigir(t, eu, http.StatusOK, "", "")
	var resposta struct {
		Usuario       struct{ Nome, Telefone string }
		TermoAceitoEm *string `json:"termo_aceito_em"`
		Pacientes     []struct {
			ID    uuid.UUID
			Papel string
		}
	}
	if err := json.Unmarshal(eu.Body.Bytes(), &resposta); err != nil {
		t.Fatal(err)
	}
	if resposta.Usuario.Nome != "Célia Fictícia" || resposta.Usuario.Telefone != telefoneNovo ||
		resposta.TermoAceitoEm == nil || len(resposta.Pacientes) != 1 ||
		resposta.Pacientes[0].ID != a.familia.Paciente || resposta.Pacientes[0].Papel != "cuidadora" {
		t.Fatalf("conta errada: %+v", resposta)
	}
	exigir(t, a.entrar(telefoneNovo, senhaTeste), http.StatusCreated, "", "")
	for _, segredo := range []string{codigo, "Fictícia", "0000000000", senhaTeste} {
		if strings.Contains(a.log.String(), segredo) {
			t.Fatal("o log traz código, nome, telefone ou senha")
		}
	}
}

// Na web a sessão vai só no cookie, e o termo só nasce aceito com `aceito_termo`.
func TestEntradaWebSemTermo(t *testing.T) {
	a := novoAmbiente(t)
	pedido := deEntrada(a.codigoDe(a.pedirConvite(a.familia.Responsavel, "responsavel")), telefoneNovo)
	pedido["aceito_termo"] = false
	w := a.usar(pedido, "Origin", origemTeste)
	exigir(t, w, http.StatusCreated, "", "")
	if len(w.Result().Cookies()) != 1 || strings.TrimSpace(w.Body.String()) != "{}" {
		t.Fatal("a web não recebeu só o cookie")
	}
	if n := a.contar(`SELECT count(*) FROM usuarios u JOIN membros m ON m.usuario_id = u.id
		WHERE u.telefone = $1 AND u.termo_aceito_em IS NULL AND m.papel = 'responsavel'`, telefoneNovo); n != 1 {
		t.Fatal("a conta não nasceu responsável e com o termo pendente")
	}
}

// RF-26: telefone de outra conta é recusado, sem alterar a conta nem o convite.
func TestTelefoneDeOutraConta(t *testing.T) {
	a := novoAmbiente(t)
	telefone := a.darSenha(a.familia.Cuidadoras[0], senhaTeste)
	codigo := a.codigoDeEntrada()
	pedido := deEntrada(codigo, telefone)
	pedido["senha"] = senhaNova
	exigir(t, a.usar(pedido), http.StatusConflict, "telefone_ja_cadastrado", "")
	exigir(t, a.entrar(telefone, senhaTeste), http.StatusCreated, "", "")
	exigir(t, a.entrar(telefone, senhaNova), http.StatusUnauthorized, "credencial_invalida", "")
	a.exigirSemUso()
	exigir(t, a.usar(deEntrada(codigo, telefoneNovo)), http.StatusCreated, "", "")
}

// RF-26: o código vale uma vez.
func TestUsoUnico(t *testing.T) {
	a := novoAmbiente(t)
	codigo := a.codigoDeEntrada()
	exigir(t, a.usar(deEntrada(codigo, telefoneNovo)), http.StatusCreated, "", "")
	exigir(t, a.usar(deEntrada(codigo, "+5500000000001")), http.StatusGone, "convite_invalido", "")
	a.exigirSituacao(codigo, `{"tipo":"entrada","situacao":"usado"}`)
}

// RF-26: usos ao mesmo tempo, com telefones diferentes, criam uma conta só.
func TestUsoSimultaneo(t *testing.T) {
	a := novoAmbiente(t)
	codigo := a.codigoDeEntrada()
	antes := a.contar(`SELECT count(*) FROM usuarios`)
	telefones := []string{"+5500000000001", "+5500000000002"}
	respostas := make([]*httptest.ResponseRecorder, len(telefones))

	// Quem segura a linha do convite faz os dois pedidos passarem juntos da
	// leitura inicial. Sem isso, um deles poderia terminar antes do outro começar.
	trava, err := a.pool.Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer trava.Rollback(context.Background())
	if _, err := trava.Exec(context.Background(), `SELECT 1 FROM convites FOR UPDATE`); err != nil {
		t.Fatal(err)
	}
	var grupo sync.WaitGroup
	for i, telefone := range telefones {
		grupo.Go(func() { respostas[i] = a.usar(deEntrada(codigo, telefone)) })
	}
	a.esperarBloqueados(len(telefones))
	if err := trava.Rollback(context.Background()); err != nil {
		t.Fatal(err)
	}
	grupo.Wait()

	status := map[int]int{}
	for _, w := range respostas {
		status[w.Code]++
	}
	if status[http.StatusCreated] != 1 || status[http.StatusGone] != 1 {
		t.Fatalf("status %v, quero um 201 e um 410", status)
	}
	if n := a.contar(`SELECT count(*) FROM usuarios`) - antes; n != 1 {
		t.Fatalf("%d contas novas, quero 1", n)
	}
}

// esperarBloqueados espera até n conexões do teste pararem numa trava de linha.
func (a *ambiente) esperarBloqueados(n int) {
	a.t.Helper()
	const consulta = `SELECT count(*) FROM pg_stat_activity
		WHERE datname = current_database() AND wait_event_type = 'Lock'`
	for range 500 {
		if a.contar(consulta) >= n {
			return
		}
		a.executar(`SELECT pg_sleep(0.01)`)
	}
	a.t.Fatalf("os %d pedidos não chegaram juntos à trava do convite", n)
}

// RF-26: o código vale 48 horas.
func TestVencido(t *testing.T) {
	a := novoAmbiente(t)
	codigo := a.codigoDeEntrada()
	passar := func(horas int) {
		a.executar(`UPDATE convites SET criado_em = criado_em - make_interval(hours => $1),
			expira_em = expira_em - make_interval(hours => $1)`, horas)
	}
	passar(47)
	a.exigirSituacao(codigo, `{"tipo":"entrada","situacao":"valido"}`)
	passar(2)
	a.exigirSituacao(codigo, `{"tipo":"entrada","situacao":"vencido"}`)
	exigir(t, a.usar(deEntrada(codigo, telefoneNovo)), http.StatusGone, "convite_invalido", "")
	a.exigirSemUso()
}

func TestInexistente(t *testing.T) {
	a := novoAmbiente(t)
	a.exigirSituacao("inventado", `{"tipo":null,"situacao":"inexistente"}`)
	exigir(t, a.usar(deEntrada("inventado", telefoneNovo)), http.StatusGone, "convite_invalido", "")
	for _, codigo := range []string{"", strings.Repeat("a", 201)} {
		exigir(t, a.pedir("POST", "/api/convites/consultar", "", corpo{"codigo": codigo}),
			http.StatusUnprocessableEntity, corpoInvalido, "codigo")
		exigir(t, a.usar(deEntrada(codigo, telefoneNovo)), http.StatusUnprocessableEntity, corpoInvalido, "codigo")
	}
}

// RF-26: a redefinição troca só a senha do destino e encerra as sessões dele.
func TestRedefinicao(t *testing.T) {
	a := novoAmbiente(t)
	destino, vizinha := a.familia.Cuidadoras[0], a.familia.Cuidadoras[1]
	telefone, telefoneVizinha := a.darSenha(destino, senhaTeste), a.darSenha(vizinha, senhaTeste)
	antiga, alheia := a.sessao(destino), a.sessao(vizinha)
	codigo := a.codigoDeRedefinicao(destino)
	a.exigirSituacao(codigo, `{"tipo":"redefinicao","situacao":"valido"}`)

	w := a.usar(corpo{"codigo": codigo, "senha": senhaNova})
	exigir(t, w, http.StatusNoContent, "", "")
	if len(w.Result().Cookies()) != 0 {
		t.Fatal("a redefinição abriu sessão")
	}
	exigir(t, a.pedir("GET", "/api/eu", antiga, nil), http.StatusUnauthorized, "nao_autenticado", "")
	exigir(t, a.entrar(telefone, senhaTeste), http.StatusUnauthorized, "credencial_invalida", "")
	exigir(t, a.entrar(telefone, senhaNova), http.StatusCreated, "", "")

	exigir(t, a.pedir("GET", "/api/eu", alheia, nil), http.StatusOK, "", "")
	exigir(t, a.entrar(telefoneVizinha, senhaTeste), http.StatusCreated, "", "")
	exigir(t, a.usar(corpo{"codigo": codigo, "senha": senhaTeste}), http.StatusGone, "convite_invalido", "")
}

// RF-26: a redefinição só aceita a senha.
func TestRedefinicaoNaoCriaConta(t *testing.T) {
	a := novoAmbiente(t)
	antes := a.contar(`SELECT count(*) FROM usuarios`)
	codigo := a.codigoDeRedefinicao(a.familia.Cuidadoras[0])
	for campo, valor := range map[string]any{
		"nome": "Célia Fictícia", "telefone": telefoneNovo, "aceito_termo": false, "aparelho": "",
	} {
		exigir(t, a.usar(corpo{"codigo": codigo, "senha": senhaNova, campo: valor}),
			http.StatusUnprocessableEntity, corpoInvalido, campo)
	}
	if n := a.contar(`SELECT count(*) FROM usuarios`); n != antes {
		t.Fatalf("%d contas, quero %d", n, antes)
	}
	a.exigirSemUso()
}

// RF-26: quem é responsável em qualquer paciente não recebe redefinição.
func TestRedefinirResponsavel(t *testing.T) {
	a := novoAmbiente(t)
	outra := testebanco.Familia(t, a.pool)
	destino := a.familia.Cuidadoras[0]
	anterior := a.codigoDeRedefinicao(destino)
	a.executar(`INSERT INTO membros (paciente_id, usuario_id, papel) VALUES ($1, $2, 'responsavel')`, outra.Paciente, destino)
	for _, id := range []uuid.UUID{destino, a.familia.Responsavel} {
		exigir(t, a.pedirRedefinicao(a.familia.Responsavel, id.String()), http.StatusUnprocessableEntity, corpoInvalido, "usuario")
	}
	// O link gerado antes de a pessoa virar responsável também cai.
	exigir(t, a.usar(corpo{"codigo": anterior, "senha": senhaNova}), http.StatusGone, "convite_invalido", "")
	a.exigirSituacao(anterior, `{"tipo":"redefinicao","situacao":"vencido"}`)
}

// RF-02: destino sem vínculo ativo com o paciente volta 404, igual a id inexistente.
func TestRedefinirForaDaEquipe(t *testing.T) {
	a := novoAmbiente(t)
	outra := testebanco.Familia(t, a.pool)
	removida := a.familia.Cuidadoras[2]
	anterior := a.codigoDeRedefinicao(removida)
	a.executar(`UPDATE membros SET situacao = 'removido' WHERE usuario_id = $1`, removida)
	for _, id := range []string{
		outra.Cuidadoras[0].String(), outra.Responsavel.String(), removida.String(), uuid.NewString(), "abc",
	} {
		exigir(t, a.pedirRedefinicao(a.familia.Responsavel, id), http.StatusNotFound, "nao_encontrado", "")
	}
	exigir(t, a.usar(corpo{"codigo": anterior, "senha": senhaNova}), http.StatusGone, "convite_invalido", "")
}

// O link de quem perdeu o acesso não devolve o acesso.
func TestAutorSemAcesso(t *testing.T) {
	a := novoAmbiente(t)
	codigo := a.codigoDeEntrada()
	a.executar(`UPDATE membros SET situacao = 'removido' WHERE usuario_id = $1`, a.familia.Responsavel)
	a.exigirSituacao(codigo, `{"tipo":"entrada","situacao":"vencido"}`)
	exigir(t, a.usar(deEntrada(codigo, telefoneNovo)), http.StatusGone, "convite_invalido", "")
}

// RF-26: o código vai no fragmento, aparece uma vez, e o banco só tem o hash.
func TestCodigoNoFragmento(t *testing.T) {
	a := novoAmbiente(t)
	w := a.pedirConvite(a.familia.Responsavel, "cuidadora")
	codigo := a.codigoDe(w)
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("a resposta com o código sai sem no-store")
	}
	var resposta map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &resposta); err != nil {
		t.Fatal(err)
	}
	if len(resposta) != 3 || !strings.HasSuffix(resposta["expira_em"], "Z") {
		t.Fatalf("resposta fora do contrato: %d campos, expira_em %q", len(resposta), resposta["expira_em"])
	}
	if n := a.contar(`SELECT count(*) FROM convites WHERE id = $1 AND codigo_hash = $2`,
		resposta["id"], credencial.HashDoToken(codigo)); n != 1 {
		t.Fatal("o banco não guarda o hash do código")
	}
	if strings.Contains(a.log.String(), codigo) {
		t.Fatal("o log traz o código")
	}
}

func TestSoResponsavelGeraLink(t *testing.T) {
	a := novoAmbiente(t)
	cuidadora := a.familia.Cuidadoras[0]
	exigir(t, a.pedirConvite(cuidadora, "cuidadora"), http.StatusForbidden, "papel_insuficiente", "")
	exigir(t, a.pedirRedefinicao(cuidadora, a.familia.Cuidadoras[1].String()), http.StatusForbidden, "papel_insuficiente", "")
	for _, papel := range []string{"", "medica"} {
		exigir(t, a.pedirConvite(a.familia.Responsavel, papel), http.StatusUnprocessableEntity, corpoInvalido, "papel")
	}
}

func TestEntradaInvalida(t *testing.T) {
	a := novoAmbiente(t)
	codigo := a.codigoDeEntrada()
	for _, caso := range []struct {
		campo string
		valor any
	}{
		{"nome", nil}, {"nome", " \t"}, {"nome", strings.Repeat("é", 201)},
		{"telefone", nil}, {"telefone", "abc"},
		{"senha", nil}, {"senha", "curta"}, {"senha", strings.Repeat("a", 201)},
		{"aparelho", strings.Repeat("a", 101)}, {"papel", "responsavel"},
	} {
		pedido := deEntrada(codigo, telefoneNovo)
		pedido[caso.campo] = caso.valor
		exigir(t, a.usar(pedido), http.StatusUnprocessableEntity, corpoInvalido, caso.campo)
	}
	a.exigirSemUso()
}

// As duas rotas públicas recusam pedido que nasceu em outro site.
func TestOrigem(t *testing.T) {
	a := novoAmbiente(t)
	codigo := a.codigoDeEntrada()
	const alheia = "https://outro.example"
	exigir(t, a.usar(deEntrada(codigo, telefoneNovo), "Origin", alheia), http.StatusForbidden, "origem_recusada", "")
	exigir(t, a.pedir("POST", "/api/convites/consultar", "", corpo{"codigo": codigo}, "Origin", alheia),
		http.StatusForbidden, "origem_recusada", "")
	a.exigirSemUso()
}

func TestRedefinirQuemAtendeOutraFamilia(t *testing.T) {
	a := novoAmbiente(t)
	outra := testebanco.Familia(t, a.pool)
	destino := a.familia.Cuidadoras[0]
	anterior := a.codigoDeRedefinicao(destino)
	a.executar(`INSERT INTO membros (paciente_id, usuario_id, papel) VALUES ($1, $2, 'cuidadora')`, outra.Paciente, destino)
	exigir(t, a.pedirRedefinicao(a.familia.Responsavel, destino.String()), http.StatusUnprocessableEntity, corpoInvalido, "usuario")
	exigir(t, a.usar(corpo{"codigo": anterior, "senha": senhaNova}), http.StatusGone, "convite_invalido", "")

	// A outra família pode reativar o vínculo removido, e a senha continuaria valendo.
	a.executar(`UPDATE membros SET situacao = 'removido' WHERE paciente_id = $1 AND usuario_id = $2`, outra.Paciente, destino)
	exigir(t, a.pedirRedefinicao(a.familia.Responsavel, destino.String()), http.StatusUnprocessableEntity, corpoInvalido, "usuario")
	exigir(t, a.usar(corpo{"codigo": anterior, "senha": senhaNova}), http.StatusGone, "convite_invalido", "")
}

func TestRedefinirDerrubaOsOutrosLinks(t *testing.T) {
	a := novoAmbiente(t)
	destino, vizinha := a.familia.Cuidadoras[0], a.familia.Cuidadoras[1]
	primeiro, segundo, alheio := a.codigoDeRedefinicao(destino), a.codigoDeRedefinicao(destino), a.codigoDeRedefinicao(vizinha)
	exigir(t, a.usar(corpo{"codigo": segundo, "senha": senhaNova}), http.StatusNoContent, "", "")
	exigir(t, a.usar(corpo{"codigo": primeiro, "senha": senhaTeste}), http.StatusGone, "convite_invalido", "")
	exigir(t, a.usar(corpo{"codigo": alheio, "senha": senhaNova}), http.StatusNoContent, "", "")
	exigir(t, a.usar(corpo{"codigo": a.codigoDeRedefinicao(destino), "senha": senhaTeste}), http.StatusNoContent, "", "")
}

// RF-26: a cuidadora promovida na mesma família também fica protegida.
func TestRedefinirPromovida(t *testing.T) {
	a := novoAmbiente(t)
	destino := a.familia.Cuidadoras[0]
	anterior := a.codigoDeRedefinicao(destino)
	a.executar(`UPDATE membros SET papel = 'responsavel' WHERE usuario_id = $1`, destino)
	exigir(t, a.pedirRedefinicao(a.familia.Responsavel, destino.String()), http.StatusUnprocessableEntity, corpoInvalido, "usuario")
	exigir(t, a.usar(corpo{"codigo": anterior, "senha": senhaNova}), http.StatusGone, "convite_invalido", "")
}

// RF-26: dois links do mesmo destino, usados ao mesmo tempo, trocam a senha uma vez.
func TestDoisLinksSimultaneos(t *testing.T) {
	a := novoAmbiente(t)
	destino := a.familia.Cuidadoras[0]
	codigos := []string{a.codigoDeRedefinicao(destino), a.codigoDeRedefinicao(destino)}
	respostas := make([]*httptest.ResponseRecorder, len(codigos))

	trava, err := a.pool.Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer trava.Rollback(context.Background())
	if _, err := trava.Exec(context.Background(), `SELECT 1 FROM usuarios WHERE id = $1 FOR UPDATE`, destino); err != nil {
		t.Fatal(err)
	}
	var grupo sync.WaitGroup
	for i, codigo := range codigos {
		grupo.Go(func() { respostas[i] = a.usar(corpo{"codigo": codigo, "senha": senhaNova}) })
	}
	a.esperarBloqueados(len(codigos))
	if err := trava.Rollback(context.Background()); err != nil {
		t.Fatal(err)
	}
	grupo.Wait()

	status := map[int]int{}
	for _, w := range respostas {
		status[w.Code]++
	}
	if status[http.StatusNoContent] != 1 || status[http.StatusGone] != 1 {
		t.Fatalf("status %v, quero um 204 e um 410", status)
	}
}

// Aceitar o convite e apagar o paciente ao mesmo tempo não dá impasse: quem usa o
// convite espera pelo paciente antes de travar o convite. A exclusão segue a ordem
// do pacote dados.
func TestUsarConviteEnquantoApaga(t *testing.T) {
	a := novoAmbiente(t)
	codigo := a.codigoDeEntrada()
	ctx := context.Background()
	exclusao, err := a.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer exclusao.Rollback(ctx)
	if _, err := exclusao.Exec(ctx, `SELECT 1 FROM pacientes WHERE id = $1 FOR UPDATE`, a.familia.Paciente); err != nil {
		t.Fatal(err)
	}
	resposta := make(chan *httptest.ResponseRecorder, 1)
	go func() { resposta <- a.usar(deEntrada(codigo, telefoneNovo)) }()
	a.esperarBloqueados(1)
	for _, sql := range []string{
		`DELETE FROM convites WHERE paciente_id = $1`,
		`DELETE FROM membros WHERE paciente_id = $1`,
		`DELETE FROM pacientes WHERE id = $1`,
	} {
		if _, err := exclusao.Exec(ctx, sql, a.familia.Paciente); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	if err := exclusao.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	exigir(t, <-resposta, http.StatusGone, "convite_invalido", "")
	if n := a.contar(`SELECT count(*) FROM usuarios WHERE telefone = $1`, telefoneNovo); n != 0 {
		t.Fatalf("%d contas do convite apagado, quero 0", n)
	}
}

// A trava do paciente no uso do convite não espera a da remoção de membro nem a do
// plantão, que é FOR NO KEY UPDATE. Sem espera, não há impasse entre elas.
func TestUsarConviteDuranteRemocao(t *testing.T) {
	a := novoAmbiente(t)
	pedidos := map[string]corpo{
		"entrada":     deEntrada(a.codigoDeEntrada(), telefoneNovo),
		"redefinicao": {"codigo": a.codigoDeRedefinicao(a.familia.Cuidadoras[0]), "senha": senhaNova},
	}
	ctx := context.Background()
	remocao, err := a.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer remocao.Rollback(ctx)
	if _, err := remocao.Exec(ctx, `SELECT 1 FROM pacientes WHERE id = $1 FOR NO KEY UPDATE`, a.familia.Paciente); err != nil {
		t.Fatal(err)
	}
	for nome, pedido := range pedidos {
		resposta := make(chan *httptest.ResponseRecorder, 1)
		go func() { resposta <- a.usar(pedido) }()
		select {
		case w := <-resposta:
			if w.Code >= 300 {
				t.Errorf("%s: status %d", nome, w.Code)
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("%s: o uso do convite esperou a trava da remoção", nome)
		}
	}
}
