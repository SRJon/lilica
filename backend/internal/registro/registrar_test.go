package registro_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"
	_ "time/tzdata"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/registro"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

var (
	fusoSP   = carregarFuso()
	agora    = time.Date(2026, 12, 22, 18, 0, 0, 0, time.UTC)
	ocorrido = time.Date(2026, 12, 22, 15, 40, 0, 0, time.UTC)
)

func carregarFuso() *time.Location {
	l, err := time.LoadLocation("America/Sao_Paulo")
	if err != nil {
		panic(err)
	}
	return l
}

type cenario struct {
	testebanco.FamiliaFicticia
	pool      *pgxpool.Pool
	cuidadora acesso.Membro
}

func novo(t *testing.T) cenario {
	t.Helper()
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	return cenario{
		FamiliaFicticia: f,
		pool:            pool,
		cuidadora:       acesso.Membro{Usuario: f.Cuidadoras[0], Paciente: f.Paciente, Papel: "cuidadora", Fuso: fusoSP},
	}
}

func (c cenario) entrada(tipo, dados string) registro.Entrada {
	return registro.Entrada{ID: uuid.New(), Tipo: tipo, OcorridoEm: ocorrido, Dados: json.RawMessage(dados)}
}

func (c cenario) contar(t *testing.T, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := c.pool.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func invalido(campo string) error {
	return web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", campo)
}

func TestTodosOsTipos(t *testing.T) {
	c := novo(t)
	casos := []struct{ tipo, dados string }{
		{"refeicao", `{"refeicao":"almoco","comeu":"metade"}`},
		{"diario", `{"como_passou":"bem"}`},
		{"liquido", `{"ml":200}`},
		{"sinal_vital", `{"medida":"pressao","sistolica":130,"diastolica":80}`},
		{"sinal_vital", `{"medida":"temperatura","valor":"36.5"}`},
		{"higiene", `{"opcao":"banho"}`},
		{"evacuacao", `{"opcao":"normal"}`},
		{"sono", `{"opcao":"acordou"}`},
		{"ocorrencia", `{"ocorrencia":"queda"}`},
	}
	for _, caso := range casos {
		e := c.entrada(caso.tipo, caso.dados)
		id, criado, err := registro.Registrar(context.Background(), c.pool, c.cuidadora, e, agora)
		if err != nil || !criado || id != e.ID {
			t.Fatalf("%s: id=%v criado=%v err=%v", caso.tipo, id, criado, err)
		}
	}
	if n := c.contar(t, `SELECT count(*) FROM registros WHERE paciente_id = $1`, c.Paciente); n != len(casos) {
		t.Fatalf("registros = %d, quer %d", n, len(casos))
	}
}

func TestTipoDose(t *testing.T) {
	err := registro.Validar("dose", json.RawMessage(`{}`))
	if !reflect.DeepEqual(err, invalido("tipo")) {
		t.Fatalf("err = %v, quer 422 com tipo", err)
	}
}

func TestValorForaDaLista(t *testing.T) {
	err := registro.Validar("refeicao", json.RawMessage(`{"refeicao":"almoco","comeu":"quase"}`))
	if !reflect.DeepEqual(err, invalido("comeu")) {
		t.Fatalf("err = %v, quer 422 com comeu", err)
	}
}

func TestChaveDesconhecida(t *testing.T) {
	err := registro.Validar("diario", json.RawMessage(`{"como_passou":"bem","extra":1}`))
	if !reflect.DeepEqual(err, invalido("extra")) {
		t.Fatalf("err = %v, quer 422 com extra", err)
	}
}

// TestCasosNegativos cobre cada regra de RF-03 que recusa. O campo esperado é o
// nome da chave que a regra acusa, nunca `dados` quando a chave é conhecida.
func TestCasosNegativos(t *testing.T) {
	casos := []struct{ tipo, dados, campo string }{
		// listas fechadas
		{"refeicao", `{"refeicao":"sesta","comeu":"tudo"}`, "refeicao"},
		{"refeicao", `{"refeicao":"almoco","comeu":"quase"}`, "comeu"},
		{"diario", `{"como_passou":"otimo"}`, "como_passou"},
		{"sinal_vital", `{"medida":"pulso","valor":"80"}`, "medida"},
		{"higiene", `{"opcao":"sesta"}`, "opcao"},
		{"evacuacao", `{"opcao":"xyz"}`, "opcao"},
		{"sono", `{"opcao":"xyz"}`, "opcao"},
		{"ocorrencia", `{"ocorrencia":"tontura"}`, "ocorrencia"},
		// limites de ml e de pressão
		{"liquido", `{"ml":0}`, "ml"},
		{"liquido", `{"ml":5001}`, "ml"},
		{"sinal_vital", `{"medida":"pressao","sistolica":0,"diastolica":80}`, "sistolica"},
		{"sinal_vital", `{"medida":"pressao","sistolica":401,"diastolica":80}`, "sistolica"},
		{"sinal_vital", `{"medida":"pressao","sistolica":130,"diastolica":0}`, "diastolica"},
		{"sinal_vital", `{"medida":"pressao","sistolica":130,"diastolica":401}`, "diastolica"},
		// valor: formato e positivo
		{"sinal_vital", `{"medida":"glicemia","valor":"abc"}`, "valor"},
		{"sinal_vital", `{"medida":"glicemia","valor":"1.2345"}`, "valor"},
		{"sinal_vital", `{"medida":"glicemia","valor":"-1"}`, "valor"},
		{"sinal_vital", `{"medida":"glicemia","valor":"0"}`, "valor"},
		{"sinal_vital", `{"medida":"glicemia","valor":"0.0"}`, "valor"},
		{"sinal_vital", `{"medida":"glicemia"}`, "valor"},
		{"sinal_vital", `{"medida":"pressao","sistolica":130,"diastolica":80,"valor":"80"}`, "valor"},
		{"sinal_vital", `{"medida":"temperatura","valor":"36.5","sistolica":130}`, "sistolica"},
		{"sinal_vital", `{"medida":"temperatura","valor":"36.5","diastolica":80}`, "diastolica"},
		// caixa trocada, chave desconhecida, tipo errado: o nome da chave
		{"refeicao", `{"refeicao":"almoco","Comeu":"nada"}`, "Comeu"},
		{"diario", `{"como_passou":"bem","extra":1}`, "extra"},
		{"liquido", `{"ml":"200"}`, "ml"},
		{"higiene", `{"opcao":"banho","autor":"x"}`, "autor"},
		{"liquido", `{"ml":200,"texto":null}`, "texto"},
		// null em qualquer chave, em todo tipo
		{"diario", `null`, "dados"},
		{"diario", `{"como_passou":null}`, "como_passou"},
		{"refeicao", `{"refeicao":"almoco","comeu":null}`, "comeu"},
		{"sinal_vital", `{"medida":"pressao","sistolica":130,"diastolica":80,"valor":null}`, "valor"},
		{"sinal_vital", `{"medida":"temperatura","valor":"36.5","sistolica":null}`, "sistolica"},
		// dados ausente ou fora de objeto
		{"diario", ``, "dados"},
		{"diario", `"bem"`, "dados"},
		{"liquido", `{"ml":200} x`, "dados"},
	}
	for _, caso := range casos {
		err := registro.Validar(caso.tipo, json.RawMessage(caso.dados))
		if !reflect.DeepEqual(err, invalido(caso.campo)) {
			t.Errorf("%s %s: err = %v, quer campo %s", caso.tipo, caso.dados, err, caso.campo)
		}
	}
}

func TestNulo(t *testing.T) {
	casos := []struct{ dados, campo string }{
		{`null`, "dados"},
		{`{"como_passou":null}`, "como_passou"},
		{`{"como_passou":"bem\u0000"}`, "como_passou"},
	}
	for _, caso := range casos {
		err := registro.Validar("diario", json.RawMessage(caso.dados))
		if !reflect.DeepEqual(err, invalido(caso.campo)) {
			t.Fatalf("%s: err = %v, quer campo %s", caso.dados, err, caso.campo)
		}
	}
}

func TestTextoNuloEMuitoLongo(t *testing.T) {
	c := novo(t)
	e := c.entrada("diario", `{"como_passou":"bem"}`)
	e.Texto = "a\x00b"
	if _, _, err := registro.Registrar(context.Background(), c.pool, c.cuidadora, e, agora); !reflect.DeepEqual(err, invalido("texto")) {
		t.Fatalf("nulo: err = %v", err)
	}
	e.Texto = strings.Repeat("a", 2001)
	if _, _, err := registro.Registrar(context.Background(), c.pool, c.cuidadora, e, agora); !reflect.DeepEqual(err, invalido("texto")) {
		t.Fatalf("2001 caracteres: err = %v", err)
	}
	e.Texto = strings.Repeat("a", 2000)
	if _, _, err := registro.Registrar(context.Background(), c.pool, c.cuidadora, e, agora); err != nil {
		t.Fatalf("2000 caracteres: err = %v", err)
	}
}

func TestMesmoId(t *testing.T) {
	c := novo(t)
	e := c.entrada("diario", `{"como_passou":"bem"}`)
	ctx := context.Background()
	primeiro, criado1, err := registro.Registrar(ctx, c.pool, c.cuidadora, e, agora)
	if err != nil || !criado1 {
		t.Fatalf("primeiro envio: criado=%v err=%v", criado1, err)
	}
	repetido, criado2, err := registro.Registrar(ctx, c.pool, c.cuidadora, e, agora)
	if err != nil || criado2 || repetido != primeiro {
		t.Fatalf("repetição: id=%v criado=%v err=%v", repetido, criado2, err)
	}
	if n := c.contar(t, `SELECT count(*) FROM registros WHERE id = $1`, e.ID); n != 1 {
		t.Fatalf("linhas = %d, quer 1", n)
	}
	outro := acesso.Membro{Usuario: c.Cuidadoras[1], Paciente: c.Paciente, Papel: "cuidadora", Fuso: fusoSP}
	if _, _, err := registro.Registrar(ctx, c.pool, outro, e, agora); !reflect.DeepEqual(err, web.Falha(http.StatusConflict, "id_em_uso", "id")) {
		t.Fatalf("outro autor: err = %v", err)
	}
}

// TestMesmoIdOutroPaciente: mesmo id e mesmo autor, mas outro paciente. Volta 409
// e não grava nada (RF-07).
func TestMesmoIdOutroPaciente(t *testing.T) {
	c := novo(t)
	ctx := context.Background()
	e := c.entrada("diario", `{"como_passou":"bem"}`)
	if _, _, err := registro.Registrar(ctx, c.pool, c.cuidadora, e, agora); err != nil {
		t.Fatal(err)
	}
	outra := testebanco.Familia(t, c.pool)
	m := acesso.Membro{Usuario: c.Cuidadoras[0], Paciente: outra.Paciente, Papel: "cuidadora", Fuso: fusoSP}
	if _, _, err := registro.Registrar(ctx, c.pool, m, e, agora); !reflect.DeepEqual(err, web.Falha(http.StatusConflict, "id_em_uso", "id")) {
		t.Fatalf("outro paciente: err = %v, quer 409 com id", err)
	}
	if n := c.contar(t, `SELECT count(*) FROM registros WHERE id = $1`, e.ID); n != 1 {
		t.Fatalf("linhas = %d, quer 1", n)
	}
}

// RF-07: só o mesmo envio repete. Conteúdo diferente com o mesmo id volta 409, e o
// gravado fica igual. As chaves de `dados` em outra ordem são o mesmo envio.
func TestMesmoIdOutroConteudo(t *testing.T) {
	c := novo(t)
	ctx := context.Background()
	base := c.entrada("ocorrencia", `{"ocorrencia":"queda"}`)
	base.Texto = "Escorregou no tapete."
	refeicao := c.entrada("refeicao", `{"refeicao":"almoco","comeu":"metade"}`)
	// O banco guarda microssegundos, e o envio pode trazer mais casas.
	refeicao.OcorridoEm = ocorrido.Add(123456789 * time.Nanosecond)
	for _, e := range []registro.Entrada{base, refeicao} {
		if _, criado, err := registro.Registrar(ctx, c.pool, c.cuidadora, e, agora); err != nil || !criado {
			t.Fatalf("primeiro envio: criado=%v err=%v", criado, err)
		}
	}
	const conteudo = `SELECT string_agg(t::text, E'\n' ORDER BY id) FROM registros t`
	var antes, depois string
	if err := c.pool.QueryRow(ctx, conteudo).Scan(&antes); err != nil {
		t.Fatal(err)
	}

	casos := []struct {
		nome    string
		base    registro.Entrada
		alterar func(*registro.Entrada)
		igual   bool
	}{
		{"tudo igual", base, func(*registro.Entrada) {}, true},
		{"chaves em outra ordem", refeicao, func(e *registro.Entrada) {
			e.Dados = json.RawMessage(`{ "comeu": "metade", "refeicao": "almoco" }`)
		}, true},
		{"mesma hora em outro fuso", refeicao, func(e *registro.Entrada) { e.OcorridoEm = e.OcorridoEm.In(fusoSP) }, true},
		{"dados", refeicao, func(e *registro.Entrada) {
			e.Dados = json.RawMessage(`{"refeicao":"almoco","comeu":"tudo"}`)
		}, false},
		{"tipo", base, func(e *registro.Entrada) {
			e.Tipo, e.Dados = "diario", json.RawMessage(`{"como_passou":"bem"}`)
		}, false},
		{"ocorrido_em", base, func(e *registro.Entrada) { e.OcorridoEm = e.OcorridoEm.Add(time.Minute) }, false},
		{"texto", base, func(e *registro.Entrada) { e.Texto = "Outro relato." }, false},
		{"importante", base, func(e *registro.Entrada) { e.Importante = true }, false},
	}
	for _, caso := range casos {
		e := caso.base
		caso.alterar(&e)
		id, criado, err := registro.Registrar(ctx, c.pool, c.cuidadora, e, agora)
		if caso.igual {
			if err != nil || criado || id != e.ID {
				t.Errorf("%s: id=%v criado=%v err=%v, quer o gravado", caso.nome, id, criado, err)
			}
			continue
		}
		if !reflect.DeepEqual(err, web.Falha(http.StatusConflict, "id_em_uso", "id")) {
			t.Errorf("%s: err = %v, quer 409 id_em_uso", caso.nome, err)
		}
	}
	if err := c.pool.QueryRow(ctx, conteudo).Scan(&depois); err != nil {
		t.Fatal(err)
	}
	if antes != depois {
		t.Error("o envio recusado alterou o registro")
	}
	if n := c.contar(t, `SELECT count(*) FROM notificacoes`); n != 0 {
		t.Errorf("o envio recusado gerou %d avisos", n)
	}
}

// O id de uma dose não vale como repetição de outro tipo de registro.
func TestIdDeDose(t *testing.T) {
	c := novo(t)
	ctx := context.Background()
	e := c.entrada("diario", `{"como_passou":"bem"}`)
	remedio, prescricao := uuid.New(), uuid.New()
	for _, passo := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
			VALUES ($1, $2, 'Remédio fictício', 'comprimido', 'oral', 30, false, 10)`, []any{remedio, c.Paciente}},
		{`INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, autor_id)
			VALUES ($1, $2, $3, $1, 'fixa', 1, '{08:00}', '2026-12-01', $4)`, []any{prescricao, c.Paciente, remedio, c.Responsavel}},
		{`INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia, remedio_id, prescricao_id, prevista_para, resultado, quantidade)
			VALUES ($1, $2, 'dose', $3, $4, '2026-12-22', $5, $6, $4, 'dada', 1)`,
			[]any{e.ID, c.Paciente, c.Cuidadoras[0], ocorrido, remedio, prescricao}},
	} {
		if _, err := c.pool.Exec(ctx, passo.sql, passo.args...); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := registro.Registrar(ctx, c.pool, c.cuidadora, e, agora); !reflect.DeepEqual(err, web.Falha(http.StatusConflict, "id_em_uso", "id")) {
		t.Fatalf("err = %v, quer 409 id_em_uso", err)
	}
}

// A dose do dia sai por índice próprio, sem ler o histórico inteiro do paciente.
func TestIndiceDasDoses(t *testing.T) {
	c := novo(t)
	ctx := context.Background()
	tx, err := c.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SET LOCAL enable_seqscan = off`); err != nil {
		t.Fatal(err)
	}
	linhas, err := tx.Query(ctx, `EXPLAIN SELECT id FROM registros WHERE tipo = 'dose'
		AND paciente_id = '`+c.Paciente.String()+`' AND prevista_para >= '2026-12-22' AND prevista_para < '2026-12-23'`)
	if err != nil {
		t.Fatal(err)
	}
	plano, err := pgx.CollectRows(linhas, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if texto := strings.Join(plano, "\n"); !strings.Contains(texto, "registros_doses_previstas") {
		t.Errorf("o plano não usa o índice das doses:\n%s", texto)
	}
}

func TestAutorEHoras(t *testing.T) {
	c := novo(t)
	ctx := context.Background()
	e := c.entrada("liquido", `{"ml":200}`)
	if _, _, err := registro.Registrar(ctx, c.pool, c.cuidadora, e, agora); err != nil {
		t.Fatal(err)
	}
	var autor uuid.UUID
	var fato, gravado time.Time
	err := c.pool.QueryRow(ctx, `SELECT autor_id, ocorrido_em, gravado_em FROM registros WHERE id = $1`, e.ID).
		Scan(&autor, &fato, &gravado)
	if err != nil {
		t.Fatal(err)
	}
	if autor != c.Cuidadoras[0] || !fato.Equal(ocorrido) || gravado.IsZero() {
		t.Fatalf("autor=%v ocorrido=%v gravado=%v", autor, fato, gravado)
	}
	futuro := c.entrada("liquido", `{"ml":200}`)
	futuro.OcorridoEm = agora.Add(6 * time.Minute)
	if _, _, err := registro.Registrar(ctx, c.pool, c.cuidadora, futuro, agora); !reflect.DeepEqual(err, invalido("ocorrido_em")) {
		t.Fatalf("futuro: err = %v", err)
	}
	// O ano zero gravado derrubaria toda leitura da linha do tempo.
	anoZero := c.entrada("liquido", `{"ml":200}`)
	anoZero.OcorridoEm = time.Date(0, 1, 1, 0, 0, 0, 0, time.FixedZone("", 5*3600))
	if _, _, err := registro.Registrar(ctx, c.pool, c.cuidadora, anoZero, agora); !reflect.DeepEqual(err, invalido("ocorrido_em")) {
		t.Fatalf("ano zero: err = %v", err)
	}
	noLimite := c.entrada("liquido", `{"ml":200}`)
	noLimite.OcorridoEm = agora.Add(5 * time.Minute)
	if _, _, err := registro.Registrar(ctx, c.pool, c.cuidadora, noLimite, agora); err != nil {
		t.Fatalf("limite exato de 5 minutos: err = %v", err)
	}
}

func TestAutorNoCorpo(t *testing.T) {
	corpo := `{"id":"` + uuid.NewString() + `","tipo":"diario","ocorrido_em":"2026-12-22T15:40:00Z","dados":{"como_passou":"bem"},"autor":"` + uuid.NewString() + `"}`
	r := httptest.NewRequest(http.MethodPost, "/registros", strings.NewReader(corpo))
	var e registro.Entrada
	if err := web.LerJSON(r, &e); !reflect.DeepEqual(err, invalido("autor")) {
		t.Fatalf("err = %v, quer 422 com autor", err)
	}
}

func TestOcorrenciaImportante(t *testing.T) {
	c := novo(t)
	ctx := context.Background()
	e := c.entrada("ocorrencia", `{"ocorrencia":"queda"}`)
	e.Importante = true
	e.Texto = "Escorregou no tapete."
	if _, _, err := registro.Registrar(ctx, c.pool, c.cuidadora, e, agora); err != nil {
		t.Fatal(err)
	}
	n := c.contar(t, `SELECT count(*) FROM notificacoes WHERE destinatario_id = $1 AND tipo = 'ocorrencia_importante'`, c.Responsavel)
	if n != 1 {
		t.Fatalf("avisos ao responsável = %d, quer 1", n)
	}
	for _, cuidadora := range c.Cuidadoras {
		if n := c.contar(t, `SELECT count(*) FROM notificacoes WHERE destinatario_id = $1`, cuidadora); n != 0 {
			t.Fatalf("cuidadora %v recebeu %d avisos, quer 0", cuidadora, n)
		}
	}
	comum := c.entrada("refeicao", `{"refeicao":"almoco","comeu":"tudo"}`)
	comum.Importante = true
	if _, _, err := registro.Registrar(ctx, c.pool, c.cuidadora, comum, agora); !reflect.DeepEqual(err, invalido("importante")) {
		t.Fatalf("importante fora de ocorrência: err = %v", err)
	}
}

// TestOcorrenciaComumSemAviso: ocorrência sem importante grava e não enfileira aviso.
func TestOcorrenciaComumSemAviso(t *testing.T) {
	c := novo(t)
	e := c.entrada("ocorrencia", `{"ocorrencia":"dor"}`)
	if _, _, err := registro.Registrar(context.Background(), c.pool, c.cuidadora, e, agora); err != nil {
		t.Fatal(err)
	}
	if n := c.contar(t, `SELECT count(*) FROM notificacoes WHERE tipo = 'ocorrencia_importante'`); n != 0 {
		t.Fatalf("avisos = %d, quer 0", n)
	}
}

func TestDiaNoFuso(t *testing.T) {
	c := novo(t)
	e := c.entrada("diario", `{"como_passou":"bem"}`)
	e.OcorridoEm = time.Date(2026, 12, 22, 23, 30, 0, 0, fusoSP).UTC()
	noite := time.Date(2026, 12, 23, 2, 35, 0, 0, time.UTC)
	if _, _, err := registro.Registrar(context.Background(), c.pool, c.cuidadora, e, noite); err != nil {
		t.Fatal(err)
	}
	var dia string
	if err := c.pool.QueryRow(context.Background(), `SELECT dia::text FROM registros WHERE id = $1`, e.ID).Scan(&dia); err != nil {
		t.Fatal(err)
	}
	if dia != "2026-12-22" {
		t.Fatalf("dia = %s, quer 2026-12-22", dia)
	}
}
