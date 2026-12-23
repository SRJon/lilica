package equipe

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/convite"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	origemTeste = "https://lilica.example"
	senhaTeste  = "senha-ficticia"
)

// ambiente é a API com as rotas de conta, convite e equipe atrás do acesso de verdade.
type ambiente struct {
	t       *testing.T
	pool    *pgxpool.Pool
	api     http.Handler
	familia testebanco.FamiliaFicticia
}

func novoAmbiente(t *testing.T) *ambiente {
	t.Helper()
	pool := testebanco.Novo(t)
	contas := conta.Novo(pool, config.Config{URLPublica: origemTeste, CookieSeguro: true})
	mux := http.NewServeMux()
	for _, rota := range slices.Concat(contas.Rotas(), convite.Rotas(pool, contas, origemTeste), Rotas(pool)) {
		handler := acesso.Proteger(pool, rota)
		if !rota.Publica {
			handler = contas.Autenticar(handler)
		}
		mux.Handle(rota.Metodo+" "+rota.Padrao, handler)
	}
	return &ambiente{
		t: t, pool: pool, familia: testebanco.Familia(t, pool),
		api: web.Registrar(slog.New(slog.DiscardHandler), mux),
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
func (a *ambiente) darSenha(usuario uuid.UUID) (telefone string) {
	a.t.Helper()
	hash, err := credencial.GerarHash(senhaTeste)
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

func (a *ambiente) entrar(telefone string) (token string) {
	a.t.Helper()
	w := a.pedir("POST", "/api/sessoes", "", map[string]any{"telefone": telefone, "senha": senhaTeste})
	exigir(a.t, w, http.StatusCreated, "")
	var aberta struct{ Token string }
	if err := json.Unmarshal(w.Body.Bytes(), &aberta); err != nil || aberta.Token == "" {
		a.t.Fatal("o login não devolveu o token")
	}
	return aberta.Token
}

func (a *ambiente) pedir(metodo, caminho, token string, corpo any) *httptest.ResponseRecorder {
	var bruto []byte
	if corpo != nil {
		bruto, _ = json.Marshal(corpo)
	}
	r := httptest.NewRequest(metodo, caminho, bytes.NewReader(bruto))
	r.Header.Set("X-Lilica-Cliente", "android")
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	a.api.ServeHTTP(w, r)
	return w
}

func (a *ambiente) caminho() string {
	return "/api/pacientes/" + a.familia.Paciente.String() + "/equipe"
}

func (a *ambiente) lista(token string) *httptest.ResponseRecorder {
	return a.pedir("GET", a.caminho(), token, nil)
}

// alterar chama `remover` ou `reativar` com uma sessão nova do autor.
func (a *ambiente) alterar(acao string, autor uuid.UUID, destino string) *httptest.ResponseRecorder {
	a.t.Helper()
	return a.pedir("POST", a.caminho()+"/"+destino+"/"+acao, a.sessao(autor), nil)
}

func (a *ambiente) promover(usuario uuid.UUID) {
	a.t.Helper()
	a.executar(`UPDATE membros SET papel = 'responsavel' WHERE usuario_id = $1`, usuario)
}

func (a *ambiente) exigirSituacao(paciente, usuario uuid.UUID, situacao string) {
	a.t.Helper()
	if n := a.contar(`SELECT count(*) FROM membros WHERE paciente_id = $1 AND usuario_id = $2 AND situacao = $3`,
		paciente, usuario, situacao); n != 1 {
		a.t.Fatalf("o vínculo não está %q", situacao)
	}
}

func (a *ambiente) responsaveisAtivos() int {
	a.t.Helper()
	return a.contar(`SELECT count(*) FROM membros
		WHERE paciente_id = $1 AND papel = 'responsavel' AND situacao = 'ativo'`, a.familia.Paciente)
}

func exigir(t *testing.T, w *httptest.ResponseRecorder, status int, codigo string) {
	t.Helper()
	var erro struct{ Codigo string }
	if codigo != "" {
		if err := json.Unmarshal(w.Body.Bytes(), &erro); err != nil {
			t.Fatalf("corpo não é JSON: %q", w.Body)
		}
	}
	if w.Code != status || erro.Codigo != codigo {
		t.Fatalf("veio %d %q, quero %d %q", w.Code, erro.Codigo, status, codigo)
	}
}

// RF-13: a remoção encerra as sessões só da pessoa e preserva os registros dela.
func TestRemover(t *testing.T) {
	a := novoAmbiente(t)
	alvo, vizinha := a.familia.Cuidadoras[0], a.familia.Cuidadoras[1]
	celular, tablet, alheia := a.sessao(alvo), a.sessao(alvo), a.sessao(vizinha)
	a.executar(`INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia, dados)
		VALUES (gen_random_uuid(), $1, 'diario', $2, now(), '2026-12-22', '{}')`, a.familia.Paciente, alvo)
	exigir(t, a.lista(celular), http.StatusOK, "")

	w := a.alterar("remover", a.familia.Responsavel, alvo.String())
	exigir(t, w, http.StatusNoContent, "")
	if w.Body.Len() != 0 {
		t.Fatalf("204 com corpo: %q", w.Body)
	}
	exigir(t, a.lista(celular), http.StatusUnauthorized, "nao_autenticado")
	exigir(t, a.lista(tablet), http.StatusUnauthorized, "nao_autenticado")
	exigir(t, a.lista(alheia), http.StatusOK, "")
	a.exigirSituacao(a.familia.Paciente, alvo, "removido")
	a.exigirSituacao(a.familia.Paciente, vizinha, "ativo")
	if n := a.contar(`SELECT count(*) FROM registros WHERE autor_id = $1 AND anulado_em IS NULL`, alvo); n != 1 {
		t.Fatalf("%d registros da pessoa removida, quero 1", n)
	}
}

// Quem atende outra família entra de novo e segue lá. Repetir a remoção não
// derruba a sessão nova: a família antiga não manda mais nela.
func TestRemoverQuemAtendeOutraFamilia(t *testing.T) {
	a := novoAmbiente(t)
	outra := testebanco.Familia(t, a.pool)
	alvo := a.familia.Cuidadoras[0]
	telefone := a.darSenha(alvo)
	a.executar(`INSERT INTO membros (paciente_id, usuario_id, papel) VALUES ($1, $2, 'cuidadora')`, outra.Paciente, alvo)
	a.executar(`INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, now())`, outra.Paciente, alvo)
	antiga := a.entrar(telefone)

	exigir(t, a.alterar("remover", a.familia.Responsavel, alvo.String()), http.StatusNoContent, "")
	exigir(t, a.lista(antiga), http.StatusUnauthorized, "nao_autenticado")
	a.exigirSituacao(outra.Paciente, alvo, "ativo")
	if n := a.contar(`SELECT count(*) FROM plantoes WHERE paciente_id = $1 AND fim IS NULL`, outra.Paciente); n != 1 {
		t.Fatal("a remoção encerrou o plantão da outra família")
	}

	nova := a.entrar(telefone)
	exigir(t, a.lista(nova), http.StatusNotFound, "nao_encontrado")
	deLa := "/api/pacientes/" + outra.Paciente.String() + "/equipe"
	exigir(t, a.pedir("GET", deLa, nova, nil), http.StatusOK, "")
	exigir(t, a.alterar("remover", a.familia.Responsavel, alvo.String()), http.StatusNoContent, "")
	exigir(t, a.pedir("GET", deLa, nova, nil), http.StatusOK, "")
}

// RF-13: o plantão aberto dela termina junto, e o de outra pessoa continua.
func TestRemoverEncerraPlantao(t *testing.T) {
	a := novoAmbiente(t)
	dePlantao, outra := a.familia.Cuidadoras[0], a.familia.Cuidadoras[1]
	a.executar(`INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, now() - interval '1 hour')`,
		a.familia.Paciente, dePlantao)
	const abertos = `SELECT count(*) FROM plantoes WHERE cuidadora_id = $1 AND fim IS NULL`

	exigir(t, a.alterar("remover", a.familia.Responsavel, outra.String()), http.StatusNoContent, "")
	if a.contar(abertos, dePlantao) != 1 {
		t.Fatal("remover outra pessoa encerrou o plantão")
	}
	exigir(t, a.alterar("remover", a.familia.Responsavel, dePlantao.String()), http.StatusNoContent, "")
	if a.contar(abertos, dePlantao) != 0 {
		t.Fatal("o plantão de quem saiu segue aberto")
	}
	if n := a.contar(`SELECT count(*) FROM plantoes WHERE cuidadora_id = $1
		AND fim BETWEEN now() - interval '1 minute' AND now() + interval '1 minute'`, dePlantao); n != 1 {
		t.Fatal("o fim do plantão não é a hora da remoção")
	}
}

// RF-33: a mesma conta e a mesma senha voltam a acessar, com o mesmo papel.
func TestReativar(t *testing.T) {
	a := novoAmbiente(t)
	alvo := a.familia.Cuidadoras[0]
	telefone := a.darSenha(alvo)
	antiga := a.entrar(telefone)
	exigir(t, a.alterar("remover", a.familia.Responsavel, alvo.String()), http.StatusNoContent, "")
	contas := a.contar(`SELECT count(*) FROM usuarios`)

	for range 2 { // repetir não altera nada
		exigir(t, a.alterar("reativar", a.familia.Responsavel, alvo.String()), http.StatusNoContent, "")
	}
	exigir(t, a.lista(antiga), http.StatusUnauthorized, "nao_autenticado")
	exigir(t, a.lista(a.entrar(telefone)), http.StatusOK, "")
	if n := a.contar(`SELECT count(*) FROM membros WHERE usuario_id = $1 AND papel = 'cuidadora' AND situacao = 'ativo'`, alvo); n != 1 {
		t.Fatal("o vínculo não voltou como cuidadora")
	}
	if n := a.contar(`SELECT count(*) FROM usuarios`); n != contas {
		t.Fatalf("%d contas, quero %d", n, contas)
	}
}

// RF-13: o último responsável ativo não sai. Responsável removido não conta.
func TestUltimoResponsavel(t *testing.T) {
	a := novoAmbiente(t)
	unico, segundo := a.familia.Responsavel, a.familia.Cuidadoras[0]
	testebanco.Familia(t, a.pool) // o responsável de outra família não conta
	sessao := a.sessao(unico)
	exigir(t, a.alterar("remover", unico, unico.String()), http.StatusConflict, "ultimo_responsavel")
	exigir(t, a.lista(sessao), http.StatusOK, "")

	a.promover(segundo)
	exigir(t, a.alterar("remover", unico, segundo.String()), http.StatusNoContent, "")
	exigir(t, a.alterar("remover", unico, unico.String()), http.StatusConflict, "ultimo_responsavel")
	exigir(t, a.alterar("reativar", unico, segundo.String()), http.StatusNoContent, "")
	exigir(t, a.alterar("remover", unico, unico.String()), http.StatusNoContent, "")
	if n := a.responsaveisAtivos(); n != 1 {
		t.Fatalf("%d responsáveis ativos, quero 1", n)
	}
}

// RF-13: dois pedidos ao mesmo tempo nunca deixam o paciente sem responsável.
func TestRemocaoSimultanea(t *testing.T) {
	for _, caso := range []struct {
		nome     string
		cruzado  bool
		recusado int
	}{
		{"um remove o outro", true, http.StatusNotFound}, // quem perdeu já não é da equipe
		{"cada um sai", false, http.StatusConflict},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			a := novoAmbiente(t)
			autores := []uuid.UUID{a.familia.Responsavel, a.familia.Cuidadoras[0]}
			a.promover(autores[1])
			destinos := slices.Clone(autores)
			if caso.cruzado {
				slices.Reverse(destinos)
			}
			status := a.simultaneos(func(i int) *httptest.ResponseRecorder {
				return a.alterar("remover", autores[i], destinos[i].String())
			})
			if status[http.StatusNoContent] != 1 || status[caso.recusado] != 1 {
				t.Errorf("status %v, quero um 204 e um %d", status, caso.recusado)
			}
			if n := a.responsaveisAtivos(); n != 1 {
				t.Errorf("%d responsáveis ativos, quero 1", n)
			}
		})
	}
}

// Quem é removido enquanto reativa alguém não consegue devolver o acesso.
func TestReativarDuranteARemocao(t *testing.T) {
	a := novoAmbiente(t)
	autor, alvo := a.familia.Responsavel, a.familia.Cuidadoras[1]
	a.executar(`UPDATE membros SET situacao = 'removido' WHERE usuario_id = $1`, alvo)
	trava, err := a.pool.Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer trava.Rollback(context.Background())
	for _, sql := range []string{
		`SELECT 1 FROM pacientes WHERE id = $1 FOR UPDATE`,
		`UPDATE membros SET situacao = 'removido' WHERE paciente_id = $1 AND papel = 'responsavel'`,
	} {
		if _, err := trava.Exec(context.Background(), sql, a.familia.Paciente); err != nil {
			t.Fatal(err)
		}
	}
	var w *httptest.ResponseRecorder
	var grupo sync.WaitGroup
	grupo.Go(func() { w = a.alterar("reativar", autor, alvo.String()) })
	a.esperarBloqueados(1)
	if err := trava.Commit(context.Background()); err != nil {
		t.Fatal(err)
	}
	grupo.Wait()
	exigir(t, w, http.StatusNotFound, "nao_encontrado")
	a.exigirSituacao(a.familia.Paciente, alvo, "removido")
}

// simultaneos segura a linha do paciente até os dois pedidos pararem nela. Sem
// isso, um deles poderia terminar antes de o outro começar.
func (a *ambiente) simultaneos(pedir func(i int) *httptest.ResponseRecorder) map[int]int {
	a.t.Helper()
	trava, err := a.pool.Begin(context.Background())
	if err != nil {
		a.t.Fatal(err)
	}
	defer trava.Rollback(context.Background())
	if _, err := trava.Exec(context.Background(), `SELECT 1 FROM pacientes FOR UPDATE`); err != nil {
		a.t.Fatal(err)
	}
	respostas := make([]*httptest.ResponseRecorder, 2)
	var grupo sync.WaitGroup
	for i := range respostas {
		grupo.Go(func() { respostas[i] = pedir(i) })
	}
	a.esperarBloqueados(len(respostas))
	if err := trava.Rollback(context.Background()); err != nil {
		a.t.Fatal(err)
	}
	grupo.Wait()
	status := map[int]int{}
	for _, w := range respostas {
		status[w.Code]++
	}
	return status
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
	a.t.Fatalf("os %d pedidos não chegaram à trava do paciente", n)
}

func TestCuidadoraNaoRemove(t *testing.T) {
	a := novoAmbiente(t)
	autora, alvo := a.familia.Cuidadoras[0], a.familia.Cuidadoras[1]
	for _, acao := range []string{"remover", "reativar"} {
		for _, id := range []uuid.UUID{alvo, autora, a.familia.Responsavel} {
			exigir(t, a.alterar(acao, autora, id.String()), http.StatusForbidden, "papel_insuficiente")
		}
	}
	a.exigirSituacao(a.familia.Paciente, alvo, "ativo")
}

// RF-02: pessoa de outra família volta 404, igual a id inexistente, e nada muda.
func TestForaDaEquipe(t *testing.T) {
	a := novoAmbiente(t)
	outra := testebanco.Familia(t, a.pool)
	ativa, removida := outra.Cuidadoras[0], outra.Cuidadoras[1]
	a.executar(`UPDATE membros SET situacao = 'removido' WHERE usuario_id = $1`, removida)
	sessao := a.sessao(ativa)
	for _, acao := range []string{"remover", "reativar"} {
		for _, id := range []string{ativa.String(), removida.String(), outra.Responsavel.String(), uuid.NewString(), "abc"} {
			exigir(t, a.alterar(acao, a.familia.Responsavel, id), http.StatusNotFound, "nao_encontrado")
		}
	}
	exigir(t, a.pedir("GET", "/api/pacientes/"+outra.Paciente.String()+"/equipe", sessao, nil), http.StatusOK, "")
	a.exigirSituacao(outra.Paciente, ativa, "ativo")
	a.exigirSituacao(outra.Paciente, removida, "removido")
}

type equipeLida struct {
	Membros  []map[string]any `json:"membros"`
	Convites []map[string]any `json:"convites"`
}

func (a *ambiente) lerLista(usuario uuid.UUID) (lida equipeLida, bruto string) {
	a.t.Helper()
	w := a.lista(a.sessao(usuario))
	exigir(a.t, w, http.StatusOK, "")
	if err := json.Unmarshal(w.Body.Bytes(), &lida); err != nil {
		a.t.Fatal(err)
	}
	return lida, w.Body.String()
}

// convidar cria um link pela API e devolve o id e o código.
func (a *ambiente) convidar(autor uuid.UUID, destino *uuid.UUID) (id, codigo string) {
	a.t.Helper()
	caminho, corpo := "/api/pacientes/"+a.familia.Paciente.String()+"/convites", map[string]any{"papel": "cuidadora"}
	if destino != nil {
		caminho, corpo = a.caminho()+"/"+destino.String()+"/redefinicao", nil
	}
	w := a.pedir("POST", caminho, a.sessao(autor), corpo)
	exigir(a.t, w, http.StatusCreated, "")
	var criado struct{ ID, Link string }
	if err := json.Unmarshal(w.Body.Bytes(), &criado); err != nil {
		a.t.Fatal(err)
	}
	_, codigo, _ = strings.Cut(criado.Link, "#")
	return criado.ID, codigo
}

// A lista traz ativos, removidos e convites pendentes, sem código nem hash.
func TestLista(t *testing.T) {
	a := novoAmbiente(t)
	testebanco.Familia(t, a.pool) // ninguém da outra família aparece
	lida, bruto := a.lerLista(a.familia.Cuidadoras[0])
	if len(lida.Membros) != 4 || !strings.Contains(bruto, `"convites":[]`) {
		t.Fatalf("lista sem convite: %s", bruto)
	}

	destino, removida := a.familia.Cuidadoras[0], a.familia.Cuidadoras[2]
	exigir(t, a.alterar("remover", a.familia.Responsavel, removida.String()), http.StatusNoContent, "")
	entrada, codigoEntrada := a.convidar(a.familia.Responsavel, nil)
	redefinicao, codigoRedefinicao := a.convidar(a.familia.Responsavel, &destino)

	for _, leitor := range []uuid.UUID{a.familia.Responsavel, destino} {
		lida, bruto = a.lerLista(leitor)
		var membros []string
		for _, m := range lida.Membros {
			if len(m) != 4 {
				t.Fatalf("membro fora do contrato: %v", m)
			}
			membros = append(membros, strings.Join([]string{
				m["usuario_id"].(string), m["nome"].(string), m["papel"].(string), m["situacao"].(string)}, "|"))
		}
		// "Dois" vem antes de "Um", e quem saiu fica no fim.
		quero := []string{
			a.familia.Responsavel.String() + "|Responsável Fictício|responsavel|ativo",
			a.familia.Cuidadoras[1].String() + "|Cuidadora Dois|cuidadora|ativo",
			destino.String() + "|Cuidadora Um|cuidadora|ativo",
			removida.String() + "|Cuidadora Três|cuidadora|removido",
		}
		if !slices.Equal(membros, quero) {
			t.Fatalf("membros:\n%s\nquero:\n%s", strings.Join(membros, "\n"), strings.Join(quero, "\n"))
		}

		if len(lida.Convites) != 2 {
			t.Fatalf("%d convites, quero 2", len(lida.Convites))
		}
		for i, c := range lida.Convites {
			if expira, _ := c["expira_em"].(string); len(c) != 5 || !strings.HasSuffix(expira, "Z") {
				t.Fatalf("convite %d fora do contrato: %v", i, c)
			}
		}
		e, r := lida.Convites[0], lida.Convites[1]
		if e["id"] != entrada || e["tipo"] != "entrada" || e["papel"] != "cuidadora" || e["usuario_destino"] != nil {
			t.Fatalf("convite de entrada: %v", e)
		}
		pessoa, _ := r["usuario_destino"].(map[string]any)
		if r["id"] != redefinicao || r["tipo"] != "redefinicao" || r["papel"] != nil ||
			len(pessoa) != 2 || pessoa["id"] != destino.String() || pessoa["nome"] != "Cuidadora Um" {
			t.Fatalf("convite de redefinição: %v", r)
		}
		for _, codigo := range []string{codigoEntrada, codigoRedefinicao} {
			hash := credencial.HashDoToken(codigo)
			for _, segredo := range []string{codigo, hex.EncodeToString(hash), base64.StdEncoding.EncodeToString(hash)} {
				if strings.Contains(bruto, segredo) {
					t.Fatal("a lista traz o código ou o hash do convite")
				}
			}
		}
	}
}

// Cada caso tira o valor de um link por uma regra do ConviteLer. A consulta
// pública e a lista precisam concordar, porque a regra está em duas queries.
func TestListaSegueAConsulta(t *testing.T) {
	a := novoAmbiente(t)
	outra := testebanco.Familia(t, a.pool)
	f := a.familia
	destino := f.Cuidadoras[0]
	segundo := f.Cuidadoras[2]
	a.promover(segundo)
	const membro = `UPDATE membros SET situacao = 'removido' WHERE usuario_id = $1`

	for _, caso := range []struct {
		nome    string
		autor   uuid.UUID
		destino *uuid.UUID
		sql     string
		arg     uuid.UUID // uuid.Nil usa o id do convite
		valido  bool
	}{
		{nome: "entrada", autor: f.Responsavel, valido: true},
		{nome: "redefinição", autor: f.Responsavel, destino: &destino, valido: true},
		{nome: "usado", autor: f.Responsavel, sql: `UPDATE convites SET usado_em = now() WHERE id = $1`},
		{nome: "vencido", autor: f.Responsavel, sql: `UPDATE convites SET expira_em = now() WHERE id = $1`},
		{nome: "autor removido", autor: segundo, sql: membro, arg: segundo},
		{nome: "autor rebaixado", autor: segundo, sql: `UPDATE membros SET papel = 'cuidadora' WHERE usuario_id = $1`, arg: segundo},
		{nome: "destino removido", autor: f.Responsavel, destino: &destino, sql: membro, arg: destino},
		{nome: "destino promovido", autor: f.Responsavel, destino: &destino,
			sql: `UPDATE membros SET papel = 'responsavel' WHERE usuario_id = $1`, arg: destino},
		{nome: "destino em outra família", autor: f.Responsavel, destino: &destino,
			sql: `INSERT INTO membros (paciente_id, usuario_id, papel, situacao)
				SELECT '` + outra.Paciente.String() + `', $1, 'cuidadora', 'removido'`, arg: destino},
		{nome: "outra redefinição usada", autor: f.Responsavel, destino: &destino,
			sql: `INSERT INTO convites (paciente_id, codigo_hash, tipo, usuario_destino_id, autor_id, expira_em, usado_em)
				SELECT paciente_id, '\x00', tipo, usuario_destino_id, autor_id, expira_em, now() FROM convites WHERE id = $1`},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			// Cada caso parte da mesma equipe, sem o que o anterior alterou.
			a.executar(`DELETE FROM convites`)
			a.executar(`DELETE FROM membros WHERE paciente_id = $1 AND usuario_id = $2`, outra.Paciente, destino)
			a.executar(`UPDATE membros SET situacao = 'ativo', papel = CASE WHEN usuario_id = ANY($2) THEN 'responsavel' ELSE 'cuidadora' END
				WHERE paciente_id = $1`, f.Paciente, []uuid.UUID{f.Responsavel, segundo})

			id, codigo := a.convidar(caso.autor, caso.destino)
			if caso.sql != "" {
				arg := caso.arg
				if arg == uuid.Nil {
					arg = uuid.MustParse(id)
				}
				a.executar(caso.sql, arg)
			}
			w := a.pedir("POST", "/api/convites/consultar", "", map[string]any{"codigo": codigo})
			exigir(t, w, http.StatusOK, "")
			if naConsulta := strings.Contains(w.Body.String(), `"situacao":"valido"`); naConsulta != caso.valido {
				t.Fatalf("a consulta diz %s", w.Body)
			}
			lida, _ := a.lerLista(f.Responsavel)
			naLista := slices.ContainsFunc(lida.Convites, func(c map[string]any) bool { return c["id"] == id })
			if naLista != caso.valido {
				t.Fatalf("na lista: %v, quero %v", naLista, caso.valido)
			}
		})
	}
}
