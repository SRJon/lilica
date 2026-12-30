package dados

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	senhaFicticia = "senha-ficticia"
	nomeFicticio  = "Pessoa Fictícia"
	pushFicticio  = "push-ficticio-"
)

// ambiente é a API com as duas rotas e duas famílias, cada uma com linha em
// toda tabela. As rotas agem sobre `familia`, e `outra` não pode mudar.
type ambiente struct {
	t              *testing.T
	pool           *pgxpool.Pool
	api            http.Handler
	familia, outra testebanco.FamiliaFicticia
}

func novoAmbiente(t *testing.T) *ambiente {
	t.Helper()
	pool := testebanco.Novo(t)
	contas := conta.Novo(pool, config.Config{URLPublica: "https://lilica.example"})
	mux := http.NewServeMux()
	for _, rota := range Rotas(pool, contas) {
		mux.Handle(rota.Metodo+" "+rota.Padrao, contas.Autenticar(acesso.Proteger(pool, rota)))
	}
	a := &ambiente{t: t, pool: pool, api: web.Registrar(slog.New(slog.DiscardHandler), mux)}
	a.familia, a.outra = a.familiaCompleta(), a.familiaCompleta()
	hash, err := credencial.GerarHash(senhaFicticia)
	if err != nil {
		t.Fatal(err)
	}
	a.executar(`UPDATE usuarios SET senha_hash = $1 WHERE id = $2`, hash, a.familia.Responsavel)
	return a
}

func (a *ambiente) executar(sql string, args ...any) {
	a.t.Helper()
	if _, err := a.pool.Exec(context.Background(), sql, args...); err != nil {
		a.t.Fatal(err)
	}
}

// familiaCompleta grava linha em cada tabela com `paciente_id`, com registro e
// prescrição que apontam para a própria tabela.
func (a *ambiente) familiaCompleta() testebanco.FamiliaFicticia {
	a.t.Helper()
	f := testebanco.Familia(a.t, a.pool)
	remedio, antiga, nova, dose := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	cuidadora := f.Cuidadoras[0]

	a.executar(`INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Remédio fictício', 'comprimido', 'oral', 30.5, false, 10)`, remedio, f.Paciente)
	a.executar(`INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, referencia_dia,
			horarios, inicio, fim, substituida_por, autor_id)
		VALUES ($1, $3, $4, $1, 'fixa', 0.5, 1.25, '{08:00}', '2026-03-02', '2026-03-09', $2, $5),
		       ($2, $3, $4, $1, 'fixa', 1, NULL, '{08:00}', '2026-03-10', NULL, NULL, $5)`,
		antiga, nova, f.Paciente, remedio, f.Responsavel)
	// A parada fica aberta e prende a prescrição nova.
	parada := uuid.New()
	a.executar(`INSERT INTO paradas (id, paciente_id, remedio_id, autor_id, motivo, parado_em)
		VALUES ($1, $2, $3, $4, 'motivo fictício', '2026-03-11T13:00:00Z')`, parada, f.Paciente, remedio, cuidadora)
	a.executar(`UPDATE prescricoes SET encerrada_em = '2026-03-11T13:00:00Z', parada_id = $2 WHERE id = $1`, nova, parada)
	a.executar(`INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia, remedio_id, prescricao_id,
			prevista_para, resultado, quantidade, conflito_com)
		VALUES ($1, $3, 'dose', $6, '2026-03-02T11:00:00Z', '2026-03-02', $4, $5, '2026-03-02T11:00:00Z', 'dada', 0.5, NULL),
		       ($2, $3, 'dose', $6, '2026-03-02T11:00:00Z', '2026-03-02', $4, $5, '2026-03-02T11:00:00Z', 'dada', 0.5, $1)`,
		dose, uuid.New(), f.Paciente, remedio, antiga, cuidadora)
	a.executar(`INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, registro_id, ocorrido_em, autor_id)
		VALUES (gen_random_uuid(), $1, $2, -0.5, 'dose', $3, '2026-03-02T11:00:00Z', $4)`, f.Paciente, remedio, dose, cuidadora)
	a.executar(`INSERT INTO embalagens_abertas (id, paciente_id, remedio_id, aberta_em, vence_em, autor_id)
		VALUES (gen_random_uuid(), $1, $2, now(), '2026-04-01', $3)`, f.Paciente, remedio, cuidadora)
	a.executar(`INSERT INTO alteracoes (paciente_id, remedio_id, autor_id, motivo, item_tipo, item_id, valor_novo)
		VALUES ($1, $2, $3, 'cadastro', 'remedio', $2, '{"rendimento": "30.5"}')`, f.Paciente, remedio, cuidadora)
	a.executar(`INSERT INTO reposicoes (paciente_id, remedio_id, responsavel_id) VALUES ($1, $2, $3)`,
		f.Paciente, remedio, cuidadora)
	a.executar(`INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, now())`, f.Paciente, cuidadora)
	a.executar(`INSERT INTO notificacoes (paciente_id, destinatario_id, tipo, chave)
		VALUES ($1, $2, 'ficticio', gen_random_uuid()::text)`, f.Paciente, f.Responsavel)
	a.executar(`INSERT INTO convites (paciente_id, codigo_hash, tipo, papel, autor_id, expira_em)
		VALUES ($1, $2, 'entrada', 'cuidadora', $3, now() + interval '2 days')`,
		f.Paciente, credencial.HashDoToken(uuid.NewString()), f.Responsavel)
	a.executar(`WITH sessao AS (
			INSERT INTO sessoes (usuario_id, token_hash, expira_em)
			VALUES ($1, $2, now() + interval '1 day') RETURNING id)
		INSERT INTO dispositivos (id, usuario_id, sessao_id, token, plataforma)
		SELECT $3, $1, id, $4, 'android' FROM sessao`,
		f.Responsavel, credencial.HashDoToken(uuid.NewString()), uuid.New(), pushFicticio+uuid.NewString())
	return f
}

func (a *ambiente) pedir(usuario uuid.UUID, metodo, sufixo, corpo string) *httptest.ResponseRecorder {
	a.t.Helper()
	token := uuid.NewString()
	a.executar(`INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	r := httptest.NewRequest(metodo, "/api/pacientes/"+a.familia.Paciente.String()+sufixo, strings.NewReader(corpo))
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	a.api.ServeHTTP(w, r)
	return w
}

func (a *ambiente) apagar(usuario uuid.UUID, senha, nome string) *httptest.ResponseRecorder {
	a.t.Helper()
	corpo, err := json.Marshal(map[string]string{"senha": senha, "nome": nome})
	if err != nil {
		a.t.Fatal(err)
	}
	return a.pedir(usuario, "POST", "/apagar", string(corpo))
}

func (a *ambiente) conferir(w *httptest.ResponseRecorder, status int, trecho string) {
	a.t.Helper()
	if w.Code != status || !strings.Contains(w.Body.String(), trecho) {
		a.t.Fatalf("resposta = %d %s, esperado %d com %q", w.Code, w.Body, status, trecho)
	}
}

type exportado struct {
	GeradoEm string                      `json:"gerado_em"`
	Tabelas  map[string][]map[string]any `json:"tabelas"`
}

func (a *ambiente) exportar() (exportado, *httptest.ResponseRecorder) {
	a.t.Helper()
	w := a.pedir(a.familia.Responsavel, "GET", "/exportacao", "")
	a.conferir(w, http.StatusOK, "")
	var arquivo exportado
	if err := json.Unmarshal(w.Body.Bytes(), &arquivo); err != nil {
		a.t.Fatal(err)
	}
	return arquivo, w
}

// coluna é uma coluna de tabela do paciente, lida do esquema do banco.
type coluna struct{ Tabela, Nome, Tipo string }

// colunasDoBanco lê `pacientes` e toda tabela com `paciente_id`. A resposta vem
// do banco, e nunca da lista que o código usa.
func (a *ambiente) colunasDoBanco() map[string][]coluna {
	a.t.Helper()
	linhas, err := a.pool.Query(context.Background(), `
		SELECT c.table_name::text, c.column_name::text, c.data_type::text
		FROM information_schema.columns c
		JOIN information_schema.tables t USING (table_schema, table_name)
		WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
		  AND (c.table_name = 'pacientes' OR EXISTS (
		    SELECT FROM information_schema.columns p
		    WHERE p.table_schema = c.table_schema AND p.table_name = c.table_name AND p.column_name = 'paciente_id'))`)
	if err != nil {
		a.t.Fatal(err)
	}
	colunas, err := pgx.CollectRows(linhas, pgx.RowToStructByPos[coluna])
	if err != nil {
		a.t.Fatal(err)
	}
	porTabela := map[string][]coluna{}
	for _, c := range colunas {
		porTabela[c.Tabela] = append(porTabela[c.Tabela], c)
	}
	return porTabela
}

// retrato é o total e o conteúdo das linhas de um paciente numa tabela.
type retrato struct {
	Total    int
	Conteudo string
}

func (a *ambiente) retratos(paciente uuid.UUID) map[string]retrato {
	a.t.Helper()
	saida := map[string]retrato{}
	for tabela := range a.colunasDoBanco() {
		chave := "paciente_id"
		if tabela == "pacientes" {
			chave = "id"
		}
		var r retrato
		err := a.pool.QueryRow(context.Background(),
			`SELECT count(*), coalesce(string_agg(t::text, E'\n' ORDER BY t::text), '') FROM `+
				pgx.Identifier{tabela}.Sanitize()+` t WHERE `+chave+` = $1`, paciente).Scan(&r.Total, &r.Conteudo)
		if err != nil {
			a.t.Fatal(err)
		}
		saida[tabela] = r
	}
	return saida
}

// cheios falha se alguma tabela está sem linha: o teste passaria sem provar nada.
func (a *ambiente) cheios(paciente uuid.UUID) map[string]retrato {
	a.t.Helper()
	retratos := a.retratos(paciente)
	for tabela, r := range retratos {
		if r.Total == 0 {
			a.t.Fatalf("familiaCompleta não grava linha em %s", tabela)
		}
	}
	return retratos
}

// diferencas compara as tabelas do banco com as que o código exporta e apaga.
func (a *ambiente) diferencas() (esquecidas, inexistentes []string) {
	a.t.Helper()
	noBanco := slices.Sorted(maps.Keys(a.colunasDoBanco()))
	var noCodigo []string
	for _, tb := range tabelas {
		noCodigo = append(noCodigo, tb.nome)
	}
	for _, nome := range noBanco {
		if !slices.Contains(noCodigo, nome) {
			esquecidas = append(esquecidas, nome)
		}
	}
	for _, nome := range noCodigo {
		if !slices.Contains(noBanco, nome) {
			inexistentes = append(inexistentes, nome)
		}
	}
	return esquecidas, inexistentes
}

// RF-14: toda tabela, toda coluna sem segredo e só as linhas do paciente.
func TestExportaTudo(t *testing.T) {
	a := novoAmbiente(t)
	// Com o banco em outro fuso, o instante ainda sai em UTC.
	a.executar(`DO $$ BEGIN
		EXECUTE format('ALTER DATABASE %I SET timezone = ''America/Sao_Paulo''', current_database());
	END $$`)
	a.pool.Reset()
	arquivo, w := a.exportar()

	doBanco := a.cheios(a.familia.Paciente)
	if len(arquivo.Tabelas) != len(doBanco) {
		t.Errorf("tabelas exportadas = %v", slices.Sorted(maps.Keys(arquivo.Tabelas)))
	}
	for tabela, colunas := range a.colunasDoBanco() {
		linhas := arquivo.Tabelas[tabela]
		if len(linhas) != doBanco[tabela].Total {
			t.Errorf("%s: %d linhas exportadas, esperado %d", tabela, len(linhas), doBanco[tabela].Total)
		}
		for _, linha := range linhas {
			conferirLinha(t, linha, colunas)
		}
	}
	if strings.Contains(w.Body.String(), a.outra.Paciente.String()) {
		t.Error("o arquivo traz linha de outro paciente")
	}
	if _, err := time.Parse(time.RFC3339, arquivo.GeradoEm); err != nil || !strings.HasSuffix(arquivo.GeradoEm, "Z") {
		t.Errorf("gerado_em = %q", arquivo.GeradoEm)
	}
	nome := regexp.MustCompile(`^attachment; filename="lilica-\d{4}-\d{2}-\d{2}\.json"$`)
	if v := w.Header().Get("Content-Disposition"); !nome.MatchString(v) {
		t.Errorf("Content-Disposition = %q", v)
	}
	if v := w.Header().Get("Cache-Control"); v != "no-store" {
		t.Errorf("Cache-Control = %q", v)
	}
	if v := arquivo.Tabelas["remedios"][0]["rendimento"]; v != "30.5" {
		t.Errorf("rendimento = %v, esperado o texto 30.5", v)
	}
}

// conferirLinha exige toda coluna do banco, menos hash, no formato do contrato.
func conferirLinha(t *testing.T, linha map[string]any, colunas []coluna) {
	t.Helper()
	for _, c := range colunas {
		valor, existe := linha[c.Nome]
		if c.Tipo == "bytea" {
			if existe {
				t.Errorf("%s.%s é segredo e saiu no arquivo", c.Tabela, c.Nome)
			}
			continue
		}
		if !existe {
			t.Errorf("%s.%s ficou fora do arquivo", c.Tabela, c.Nome)
		}
		if valor == nil {
			continue
		}
		texto, ehTexto := valor.(string)
		switch c.Tipo {
		case "numeric":
			if !ehTexto {
				t.Errorf("%s.%s = %v, esperado decimal em texto", c.Tabela, c.Nome, valor)
			}
		case "date":
			if _, err := time.Parse(time.DateOnly, texto); err != nil {
				t.Errorf("%s.%s = %v, esperado só o dia", c.Tabela, c.Nome, valor)
			}
		case "timestamp with time zone":
			instante, err := time.Parse(time.RFC3339, texto)
			if _, desvio := instante.Zone(); err != nil || desvio != 0 {
				t.Errorf("%s.%s = %v, esperado RFC 3339 em UTC", c.Tabela, c.Nome, valor)
			}
		}
	}
}

// RF-14
func TestExportaSemSegredo(t *testing.T) {
	a := novoAmbiente(t)
	arquivo, w := a.exportar()
	corpo := w.Body.String()

	var senha, push string
	var sessao, convite []byte
	err := a.pool.QueryRow(context.Background(), `SELECT u.senha_hash, d.token, s.token_hash, c.codigo_hash
		FROM usuarios u
		JOIN dispositivos d ON d.usuario_id = u.id
		JOIN sessoes s ON s.id = d.sessao_id
		JOIN convites c ON c.autor_id = u.id
		WHERE u.id = $1`, a.familia.Responsavel).Scan(&senha, &push, &sessao, &convite)
	if err != nil {
		t.Fatal(err)
	}
	segredos := map[string]string{"hash de senha": senha, "token de push": push}
	for nome, hash := range map[string][]byte{"sessão": sessao, "convite": convite} {
		segredos[nome+" em hex"] = hex.EncodeToString(hash)
		segredos[nome+" em base64"] = base64.StdEncoding.EncodeToString(hash)
	}
	for nome, segredo := range segredos {
		if strings.Contains(corpo, segredo) {
			t.Errorf("o arquivo traz %s", nome)
		}
	}
	suspeita := regexp.MustCompile(`hash|token|senha`)
	for tabela, linhas := range arquivo.Tabelas {
		for _, linha := range linhas {
			for chave := range linha {
				if suspeita.MatchString(chave) {
					t.Errorf("o arquivo traz %s.%s", tabela, chave)
				}
			}
		}
	}
}

// Tabela nova com `paciente_id` tem de entrar em `tabelas`, ou o dado dela
// ficaria fora do arquivo e travaria a exclusão.
func TestTabelaNova(t *testing.T) {
	a := novoAmbiente(t)
	esquecidas, inexistentes := a.diferencas()
	if len(esquecidas) > 0 || len(inexistentes) > 0 {
		t.Fatalf("fora de `tabelas`: %v. Em `tabelas` e fora do banco: %v", esquecidas, inexistentes)
	}
	a.executar(`CREATE TABLE tabela_ficticia (paciente_id uuid NOT NULL REFERENCES pacientes (id))`)
	if esquecidas, _ = a.diferencas(); !slices.Equal(esquecidas, []string{"tabela_ficticia"}) {
		t.Errorf("esquecidas = %v, esperado tabela_ficticia", esquecidas)
	}
}

// RF-54: a parada sai no arquivo, e a prescrição diz qual parada a encerrou.
func TestExportaParadas(t *testing.T) {
	a := novoAmbiente(t)
	arquivo, _ := a.exportar()
	paradas := arquivo.Tabelas["paradas"]
	if len(paradas) != 1 {
		t.Fatalf("paradas exportadas = %v, esperada uma", paradas)
	}
	p := paradas[0]
	if p["motivo"] != "motivo fictício" || p["autor_id"] != a.familia.Cuidadoras[0].String() || p["desfeita"] != false {
		t.Errorf("parada = %v", p)
	}
	if v, existe := p["voltou_em"]; !existe || v != nil {
		t.Errorf("voltou_em = %v (existe: %v), esperado nulo", v, existe)
	}
	presas := 0
	for _, linha := range arquivo.Tabelas["prescricoes"] {
		if linha["parada_id"] == p["id"] {
			presas++
		}
	}
	if presas != 1 {
		t.Errorf("prescrições presas à parada = %d, esperada uma", presas)
	}
}

// RF-54: a parada aberta, com prescrição presa a ela, não trava a exclusão. A do
// outro paciente fica.
func TestExcluiParadas(t *testing.T) {
	a := novoAmbiente(t)
	a.cheios(a.familia.Paciente)
	a.conferir(a.apagar(a.familia.Responsavel, senhaFicticia, nomeFicticio), http.StatusNoContent, "")
	if n := a.retratos(a.familia.Paciente)["paradas"].Total; n != 0 {
		t.Errorf("sobraram %d paradas do paciente", n)
	}
	if n := a.retratos(a.outra.Paciente)["paradas"].Total; n != 1 {
		t.Errorf("paradas do outro paciente = %d, esperada uma", n)
	}
}

// RF-14
func TestApaga(t *testing.T) {
	a := novoAmbiente(t)
	a.cheios(a.familia.Paciente)
	// O teclado do celular põe um espaço depois do nome.
	a.conferir(a.apagar(a.familia.Responsavel, senhaFicticia, nomeFicticio+" "), http.StatusNoContent, "")
	for tabela, r := range a.retratos(a.familia.Paciente) {
		if r.Total != 0 {
			t.Errorf("%s ainda guarda %d linhas do paciente", tabela, r.Total)
		}
	}
	a.conferir(a.apagar(a.familia.Responsavel, senhaFicticia, nomeFicticio), http.StatusNotFound, "nao_encontrado")
}

// A liberação do DELETE acaba com a transação: a conexão volta limpa ao pool.
func TestLiberacaoNaoVaza(t *testing.T) {
	a := novoAmbiente(t)
	a.conferir(a.apagar(a.familia.Responsavel, senhaFicticia, nomeFicticio), http.StatusNoContent, "")
	for _, conexao := range a.pool.AcquireAllIdle(context.Background()) {
		var liberado string
		err := conexao.QueryRow(context.Background(),
			`SELECT coalesce(current_setting('lilica.apagar_paciente', true), '')`).Scan(&liberado)
		conexao.Release()
		if err != nil || liberado != "" {
			t.Errorf("liberado = %q, erro %v", liberado, err)
		}
	}
}

// RF-14: as falhas contam no limite do login.
func TestSenhaErrada(t *testing.T) {
	a := novoAmbiente(t)
	antes := a.cheios(a.familia.Paciente)
	for range 10 {
		a.conferir(a.apagar(a.familia.Responsavel, "senha-errada", nomeFicticio), http.StatusUnauthorized, "credencial_invalida")
	}
	a.conferir(a.apagar(a.familia.Responsavel, senhaFicticia, nomeFicticio), http.StatusTooManyRequests, "muitas_tentativas")
	if !maps.Equal(antes, a.retratos(a.familia.Paciente)) {
		t.Error("a senha errada alterou os dados")
	}
}

// RF-14
func TestNomeErrado(t *testing.T) {
	a := novoAmbiente(t)
	antes := a.cheios(a.familia.Paciente)
	for _, nome := range []string{"", "Pessoa", "pessoa fictícia", "Responsável Fictício"} {
		a.conferir(a.apagar(a.familia.Responsavel, senhaFicticia, nome), http.StatusUnprocessableEntity, `"detalhe":"nome"`)
	}
	if !maps.Equal(antes, a.retratos(a.familia.Paciente)) {
		t.Error("o nome errado alterou os dados")
	}
}

// RF-14
func TestCuidadora(t *testing.T) {
	a := novoAmbiente(t)
	antes := a.cheios(a.familia.Paciente)
	cuidadora := a.familia.Cuidadoras[0]
	a.conferir(a.pedir(cuidadora, "GET", "/exportacao", ""), http.StatusForbidden, "papel_insuficiente")
	a.conferir(a.apagar(cuidadora, senhaFicticia, nomeFicticio), http.StatusForbidden, "papel_insuficiente")
	if !maps.Equal(antes, a.retratos(a.familia.Paciente)) {
		t.Error("o pedido da cuidadora alterou os dados")
	}
}

// RF-14: totais e conteúdo do outro paciente ficam iguais.
func TestOutroPacienteIntacto(t *testing.T) {
	a := novoAmbiente(t)
	antes := a.cheios(a.outra.Paciente)
	a.conferir(a.apagar(a.familia.Responsavel, senhaFicticia, nomeFicticio), http.StatusNoContent, "")
	depois := a.retratos(a.outra.Paciente)
	for tabela := range antes {
		if antes[tabela] != depois[tabela] {
			t.Errorf("%s do outro paciente: %d linhas antes, %d depois, ou conteúdo diferente",
				tabela, antes[tabela].Total, depois[tabela].Total)
		}
	}
}

// RF-14
func TestContasContinuam(t *testing.T) {
	a := novoAmbiente(t)
	pessoas := append([]uuid.UUID{a.familia.Responsavel}, a.familia.Cuidadoras[:]...)
	a.conferir(a.apagar(a.familia.Responsavel, senhaFicticia, nomeFicticio), http.StatusNoContent, "")
	var contas, vinculos int
	err := a.pool.QueryRow(context.Background(), `SELECT
		(SELECT count(*) FROM usuarios WHERE id = ANY ($1)),
		(SELECT count(*) FROM membros WHERE usuario_id = ANY ($1))`, pessoas).Scan(&contas, &vinculos)
	if err != nil {
		t.Fatal(err)
	}
	if contas != len(pessoas) || vinculos != 0 {
		t.Errorf("contas = %d e vínculos = %d, esperado %d e 0", contas, vinculos, len(pessoas))
	}
}

// A falha no último passo desfaz os anteriores.
func TestFalhaDesfazTudo(t *testing.T) {
	a := novoAmbiente(t)
	a.executar(`CREATE TABLE tabela_ficticia (paciente_id uuid NOT NULL REFERENCES pacientes (id))`)
	a.executar(`INSERT INTO tabela_ficticia VALUES ($1)`, a.familia.Paciente)
	antes := a.cheios(a.familia.Paciente)
	a.conferir(a.apagar(a.familia.Responsavel, senhaFicticia, nomeFicticio), http.StatusInternalServerError, "erro_interno")
	if !maps.Equal(antes, a.retratos(a.familia.Paciente)) {
		t.Error("a exclusão que falhou apagou parte dos dados")
	}
}

// O arquivo precisa dizer quem registrou, mesmo depois de a pessoa sair da equipe.
func TestExportaNomeDoAutor(t *testing.T) {
	a := novoAmbiente(t)
	quemSaiu := a.familia.Cuidadoras[0]
	a.executar(`UPDATE membros SET situacao = 'removido' WHERE usuario_id = $1`, quemSaiu)
	arquivo, w := a.exportar()
	nomes := map[any]any{}
	for _, linha := range arquivo.Tabelas["membros"] {
		nomes[linha["usuario_id"]] = linha["nome"]
	}
	if nomes[quemSaiu.String()] != "Cuidadora Um" {
		t.Errorf("nomes = %v", nomes)
	}
	var telefone string
	if err := a.pool.QueryRow(context.Background(), `SELECT telefone FROM usuarios WHERE id = $1`, quemSaiu).Scan(&telefone); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(w.Body.String(), telefone) {
		t.Error("o arquivo traz telefone")
	}
}

// RF-02 e RF-14: o vínculo é relido depois da trava. Quem o perde, ou deixa de ser
// responsável, enquanto o pedido espera, não apaga nada.
func TestApagarDepoisDeRemovido(t *testing.T) {
	casos := []struct {
		nome, alteracao string
		status          int
		codigo          string
	}{
		{"removido", `UPDATE membros SET situacao = 'removido' WHERE paciente_id = $1 AND usuario_id = $2`, http.StatusNotFound, "nao_encontrado"},
		{"rebaixado", `UPDATE membros SET papel = 'cuidadora' WHERE paciente_id = $1 AND usuario_id = $2`, http.StatusForbidden, "papel_insuficiente"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			a := novoAmbiente(t)
			ctx := context.Background()
			remocao, err := a.pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer remocao.Rollback(ctx)
			// A mesma trava de EquipeTravarPaciente.
			if _, err := remocao.Exec(ctx, `SELECT 1 FROM pacientes WHERE id = $1 FOR NO KEY UPDATE`, a.familia.Paciente); err != nil {
				t.Fatal(err)
			}
			if _, err := remocao.Exec(ctx, caso.alteracao, a.familia.Paciente, a.familia.Responsavel); err != nil {
				t.Fatal(err)
			}
			resposta := make(chan *httptest.ResponseRecorder, 1)
			go func() { resposta <- a.apagar(a.familia.Responsavel, senhaFicticia, nomeFicticio) }()
			a.esperarTrava()
			if err := remocao.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			a.conferir(<-resposta, caso.status, caso.codigo)
			a.cheios(a.familia.Paciente)
		})
	}
}

// esperarTrava espera até o pedido parar numa trava do banco.
func (a *ambiente) esperarTrava() {
	a.t.Helper()
	for range 500 {
		var parados int
		err := a.pool.QueryRow(context.Background(), `SELECT count(*) FROM pg_stat_activity
			WHERE datname = current_database() AND wait_event_type = 'Lock'`).Scan(&parados)
		if err != nil {
			a.t.Fatal(err)
		}
		if parados > 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	a.t.Fatal("o pedido não chegou à trava do paciente")
}

// O aviso que saiu da fila guarda `infinity`, que não é instante RFC 3339.
func TestExportaAvisoForaDaFila(t *testing.T) {
	a := novoAmbiente(t)
	a.executar(`UPDATE notificacoes SET proxima_em = 'infinity' WHERE paciente_id = $1`, a.familia.Paciente)
	arquivo, _ := a.exportar()
	for _, linha := range arquivo.Tabelas["notificacoes"] {
		if valor, existe := linha["proxima_em"]; !existe || valor != nil {
			t.Errorf("proxima_em = %v (existe: %v), esperado nulo", valor, existe)
		}
	}
}
