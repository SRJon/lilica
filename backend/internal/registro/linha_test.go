package registro_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/dose"
	"github.com/SRJon/lilica/backend/internal/registro"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

// refeicao grava o relato com o fato alguns minutos depois de `ocorrido`.
func (c cenario) refeicao(t *testing.T, m acesso.Membro, qual, comeu, texto string, minuto int) uuid.UUID {
	t.Helper()
	e := c.entrada("refeicao", `{"refeicao":"`+qual+`","comeu":"`+comeu+`"}`)
	e.Texto, e.OcorridoEm = texto, ocorrido.Add(time.Duration(minuto)*time.Minute)
	if _, _, err := registro.Registrar(t.Context(), c.pool, m, e, agora); err != nil {
		t.Fatal(err)
	}
	return e.ID
}

// encher grava diários em lote. Cada grupo de três tem o mesmo ocorrido_em, e os
// grupos distam um microssegundo: a posição da página precisa dos dois campos.
func (c cenario) encher(t *testing.T, quantos int, inicio time.Time) {
	t.Helper()
	c.executar(t, `INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia, dados)
		SELECT gen_random_uuid(), $1, 'diario', $2, $3::timestamptz - (i / 3) * interval '1 microsecond', '2026-12-22', '{"como_passou":"bem"}'
		FROM generate_series(0, $4::int - 1) i`, c.Paciente, c.Cuidadoras[0], inicio, quantos)
}

func (c cenario) linha(m acesso.Membro, f registro.Filtro) (p registro.Pagina, err error) {
	ctx := context.Background()
	err = pgx.BeginFunc(ctx, c.pool, func(tx pgx.Tx) error {
		p, err = registro.Linha(ctx, tx, m, f)
		return err
	})
	return p, err
}

func (c cenario) pagina(t *testing.T, f registro.Filtro) registro.Pagina {
	t.Helper()
	p, err := c.linha(c.cuidadora, f)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func ids(itens []registro.Registro) []uuid.UUID {
	saida := make([]uuid.UUID, 0, len(itens))
	for _, r := range itens {
		saida = append(saida, r.ID)
	}
	return saida
}

// exigirMarcas confere os registros da página, na ordem, com a marca de cada um.
func exigirMarcas(t *testing.T, p registro.Pagina, marca bool, esperados ...uuid.UUID) {
	t.Helper()
	if !slices.Equal(ids(p.Itens), esperados) {
		t.Fatalf("ids = %v, quer %v", ids(p.Itens), esperados)
	}
	for _, r := range p.Itens {
		if r.Divergente != marca {
			t.Errorf("%s: divergente = %v, quer %v", r.ID, r.Divergente, marca)
		}
	}
}

// api monta as rotas atrás do Autenticar e do Proteger de verdade. O log vai para `saida`.
func (c cenario) api(saida *bytes.Buffer) http.Handler {
	servico := conta.Novo(c.pool, config.Config{URLPublica: "https://lilica.example"})
	mux := http.NewServeMux()
	for _, rota := range registro.Rotas(c.pool) {
		mux.Handle(rota.Metodo+" "+rota.Padrao, servico.Autenticar(acesso.Proteger(c.pool, rota)))
	}
	return web.Registrar(slog.New(slog.NewTextHandler(saida, &slog.HandlerOptions{Level: slog.LevelDebug})), mux)
}

func (c cenario) chamar(t *testing.T, usuario uuid.UUID, metodo, sufixo, corpo string) *httptest.ResponseRecorder {
	t.Helper()
	return c.chamarCom(t, &bytes.Buffer{}, usuario, metodo, sufixo, corpo)
}

func (c cenario) chamarCom(t *testing.T, saida *bytes.Buffer, usuario uuid.UUID, metodo, sufixo, corpo string) *httptest.ResponseRecorder {
	t.Helper()
	token := uuid.NewString()
	c.executar(t, `INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	r := httptest.NewRequest(metodo, "/api/pacientes/"+c.Paciente.String()+"/registros"+sufixo, strings.NewReader(corpo))
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	c.api(saida).ServeHTTP(w, r)
	return w
}

func lerCorpo(t *testing.T, w *httptest.ResponseRecorder, status int) map[string]any {
	t.Helper()
	if w.Code != status {
		t.Fatalf("status = %d %s, quer %d", w.Code, w.Body, status)
	}
	var v map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func exigirErro(t *testing.T, w *httptest.ResponseRecorder, status int, codigo, detalhe string) {
	t.Helper()
	v := lerCorpo(t, w, status)
	if v["codigo"] != codigo || v["detalhe"] != detalhe {
		t.Fatalf("erro = %v, quer %s com detalhe %q", v, codigo, detalhe)
	}
}

func pessoaJSON(id uuid.UUID, nome string) map[string]any {
	return map[string]any{"id": id.String(), "nome": nome}
}

// exigirJSON compara o registro inteiro com o esquema `Registro`. gravado_em é a
// hora do servidor, então só a presença é conferida.
func exigirJSON(t *testing.T, obtido any, esperado map[string]any) {
	t.Helper()
	r, _ := obtido.(map[string]any)
	if texto, _ := r["gravado_em"].(string); !strings.HasSuffix(texto, "Z") {
		t.Errorf("gravado_em = %v, quer instante em UTC", r["gravado_em"])
	}
	delete(r, "gravado_em")
	if !reflect.DeepEqual(r, esperado) {
		t.Fatalf("registro = %v\nquer       %v", r, esperado)
	}
}

func registroJSON(id uuid.UUID, tipo string, autor map[string]any, quando, texto string, dados any) map[string]any {
	return map[string]any{
		"id": id.String(), "tipo": tipo, "autor": autor, "ocorrido_em": quando, "dia": "2026-12-22",
		"dados": dados, "dose": nil, "texto": texto, "importante": false, "divergente": false,
		"fora_do_limite": false, "conflito": nil, "anulacao": nil,
	}
}

// RF-24: os dois relatos saem como foram escritos, e só a marca diz que divergem.
func TestDivergentes(t *testing.T) {
	c := novo(t)
	tudo := c.refeicao(t, c.cuidadora, "almoco", "tudo", "", 0)
	nada := c.refeicao(t, c.outra(), "almoco", "nada", "Deixou o prato cheio.", -10)
	v := lerCorpo(t, c.chamar(t, c.Responsavel, "GET", "", ""), http.StatusOK)
	itens, _ := v["itens"].([]any)
	if cursor, tem := v["proximo_cursor"]; len(v) != 2 || len(itens) != 2 || !tem || cursor != nil {
		t.Fatalf("página = %v, quer dois itens e proximo_cursor nulo", v)
	}
	um := registroJSON(tudo, "refeicao", pessoaJSON(c.Cuidadoras[0], "Cuidadora Um"), "2026-12-22T15:40:00Z", "",
		map[string]any{"refeicao": "almoco", "comeu": "tudo"})
	dois := registroJSON(nada, "refeicao", pessoaJSON(c.Cuidadoras[1], "Cuidadora Dois"), "2026-12-22T15:30:00Z", "Deixou o prato cheio.",
		map[string]any{"refeicao": "almoco", "comeu": "nada"})
	um["divergente"], dois["divergente"] = true, true
	exigirJSON(t, itens[0], um)
	exigirJSON(t, itens[1], dois)
}

func TestRespostaIgual(t *testing.T) {
	c := novo(t)
	a := c.refeicao(t, c.cuidadora, "almoco", "tudo", "", 1)
	b := c.refeicao(t, c.outra(), "almoco", "tudo", "", 0)
	exigirMarcas(t, c.pagina(t, registro.Filtro{}), false, a, b)
}

func TestTextoDiferente(t *testing.T) {
	c := novo(t)
	a := c.refeicao(t, c.cuidadora, "almoco", "metade", "Comeu o feijão.", 1)
	b := c.refeicao(t, c.outra(), "almoco", "metade", "Deixou a carne.", 0)
	exigirMarcas(t, c.pagina(t, registro.Filtro{}), false, a, b)
}

// RF-04 e RF-24: o anulado segue na lista com autor e motivo, e nenhum dos dois fica marcado.
func TestAnularTiraMarca(t *testing.T) {
	c := novo(t)
	a := c.refeicao(t, c.cuidadora, "almoco", "tudo", "", 1)
	b := c.refeicao(t, c.outra(), "almoco", "nada", "", 0)
	exigirMarcas(t, c.pagina(t, registro.Filtro{}), true, a, b)
	c.anular(t, c.responsavel(), b)
	p := c.pagina(t, registro.Filtro{})
	exigirMarcas(t, p, false, a, b)
	if p.Itens[0].Anulacao != nil {
		t.Errorf("o relato válido saiu com anulação %v", p.Itens[0].Anulacao)
	}
	quer := &registro.Anulacao{Autor: registro.Pessoa{ID: c.Responsavel, Nome: "Responsável Fictício"}, AnuladoEm: agora, Motivo: engano}
	if !reflect.DeepEqual(p.Itens[1].Anulacao, quer) {
		t.Errorf("anulação = %+v, quer %+v", p.Itens[1].Anulacao, quer)
	}
	if string(p.Itens[1].Dados) != `{"comeu": "nada", "refeicao": "almoco"}` {
		t.Errorf("dados do anulado = %s", p.Itens[1].Dados)
	}
}

func TestRefeicoesDiferentes(t *testing.T) {
	c := novo(t)
	a := c.refeicao(t, c.cuidadora, "jantar", "nada", "", 1)
	b := c.refeicao(t, c.outra(), "almoco", "tudo", "", 0)
	ontem := c.refeicao(t, c.outra(), "almoco", "nada", "", -24*60)
	exigirMarcas(t, c.pagina(t, registro.Filtro{}), false, a, b, ontem)
}

// O par do relato fica em outra página, e a marca continua nos dois.
func TestMarcaComParAusente(t *testing.T) {
	c := novo(t)
	novoRelato := c.refeicao(t, c.cuidadora, "almoco", "tudo", "", 60)
	c.encher(t, 60, ocorrido)
	velho := c.refeicao(t, c.outra(), "almoco", "nada", "", -60)

	p1 := c.pagina(t, registro.Filtro{})
	if slices.Contains(ids(p1.Itens), velho) || p1.Itens[0].ID != novoRelato || !p1.Itens[0].Divergente {
		t.Fatalf("página 1: primeiro = %+v, quer o relato novo com marca e sem o par", p1.Itens[0])
	}
	p2 := c.pagina(t, registro.Filtro{Cursor: *p1.ProximoCursor})
	ultimo := p2.Itens[len(p2.Itens)-1]
	if ultimo.ID != velho || !ultimo.Divergente {
		t.Fatalf("página 2: último = %+v, quer o relato velho com marca", ultimo)
	}

	// O filtro da lista não muda a comparação.
	exigirMarcas(t, c.pagina(t, registro.Filtro{Dia: "2026-12-22", Refeicao: "almoco"}), true, novoRelato, velho)
}

func (c cenario) percorrer(t *testing.T, f registro.Filtro) (tamanhos []int, todos []registro.Registro) {
	t.Helper()
	for range 10 {
		p := c.pagina(t, f)
		tamanhos, todos = append(tamanhos, len(p.Itens)), append(todos, p.Itens...)
		if p.ProximoCursor == nil {
			return tamanhos, todos
		}
		f.Cursor = *p.ProximoCursor
	}
	t.Fatal("a paginação não termina")
	return nil, nil
}

// Os registros 50 e 51, e os 100 e 101, têm o mesmo ocorrido_em.
func TestPaginas(t *testing.T) {
	c := novo(t)
	c.encher(t, 120, ocorrido)
	tamanhos, todos := c.percorrer(t, registro.Filtro{})
	if !slices.Equal(tamanhos, []int{50, 50, 20}) {
		t.Fatalf("páginas = %v, quer 50, 50 e 20", tamanhos)
	}
	for _, i := range []int{49, 99} {
		if !todos[i].OcorridoEm.Equal(todos[i+1].OcorridoEm) {
			t.Fatalf("cenário: a virada %d não cai num empate", i)
		}
	}
	for i := 1; i < len(todos); i++ {
		a, b := todos[i-1], todos[i]
		ordem := b.OcorridoEm.Compare(a.OcorridoEm)
		if ordem > 0 || ordem == 0 && bytes.Compare(b.ID[:], a.ID[:]) >= 0 {
			t.Fatalf("posição %d fora de ordem ou repetida: %v %s depois de %v %s", i, b.OcorridoEm, b.ID, a.OcorridoEm, a.ID)
		}
	}
}

// Cinquenta registros cabem numa página só: não há cursor para uma página vazia.
func TestPaginaCheia(t *testing.T) {
	c := novo(t)
	c.encher(t, 50, ocorrido)
	if tamanhos, _ := c.percorrer(t, registro.Filtro{}); !slices.Equal(tamanhos, []int{50}) {
		t.Fatalf("páginas = %v, quer uma de 50", tamanhos)
	}
}

func TestLinhaVazia(t *testing.T) {
	c := novo(t)
	w := c.chamar(t, c.Cuidadoras[0], "GET", "", "")
	if corpo := strings.TrimSpace(w.Body.String()); w.Code != http.StatusOK || corpo != `{"itens":[],"proximo_cursor":null}` {
		t.Fatalf("resposta = %d %s", w.Code, corpo)
	}
}

// Registro que entra entre duas páginas, no topo ou no trecho já lido, não
// desloca a página seguinte. O que entra no trecho por ler aparece.
func TestNovoEntrePaginas(t *testing.T) {
	c := novo(t)
	c.encher(t, 60, ocorrido)
	p1 := c.pagina(t, registro.Filtro{})
	c.refeicao(t, c.cuidadora, "almoco", "tudo", "", 30)
	c.encher(t, 3, p1.Itens[0].OcorridoEm)
	atrasado := c.refeicao(t, c.cuidadora, "cafe", "tudo", "", -30)
	p2 := c.pagina(t, registro.Filtro{Cursor: *p1.ProximoCursor})
	if len(p2.Itens) != 11 || p2.Itens[10].ID != atrasado {
		t.Fatalf("página 2 com %d itens, quer os 10 que faltavam e o atrasado", len(p2.Itens))
	}
	for _, id := range ids(p2.Itens) {
		if slices.Contains(ids(p1.Itens), id) {
			t.Fatalf("%s repetido", id)
		}
	}
}

func TestFiltro(t *testing.T) {
	c := novo(t)
	almoco := c.refeicao(t, c.cuidadora, "almoco", "tudo", "", 3)
	jantar := c.refeicao(t, c.cuidadora, "jantar", "tudo", "", 2)
	diario := c.diario(t)
	ontem := c.refeicao(t, c.cuidadora, "almoco", "tudo", "", -24*60)
	casos := []struct {
		filtro    registro.Filtro
		esperados []uuid.UUID
	}{
		{registro.Filtro{Dia: "2026-12-22"}, []uuid.UUID{almoco, jantar, diario}},
		{registro.Filtro{Tipo: "refeicao"}, []uuid.UUID{almoco, jantar, ontem}},
		{registro.Filtro{Refeicao: "almoco"}, []uuid.UUID{almoco, ontem}},
		{registro.Filtro{Dia: "2026-12-22", Tipo: "refeicao"}, []uuid.UUID{almoco, jantar}},
		{registro.Filtro{Dia: "2026-12-21", Tipo: "refeicao", Refeicao: "almoco"}, []uuid.UUID{ontem}},
		{registro.Filtro{Tipo: "diario", Refeicao: "almoco"}, nil},
		{registro.Filtro{Tipo: "dose"}, nil},
	}
	for _, caso := range casos {
		if obtidos := ids(c.pagina(t, caso.filtro).Itens); !slices.Equal(obtidos, caso.esperados) {
			t.Errorf("%+v: %v, quer %v", caso.filtro, obtidos, caso.esperados)
		}
	}
	// Pela rota, com os nomes do contrato.
	v := lerCorpo(t, c.chamar(t, c.Responsavel, "GET", "?dia=2026-12-22&tipo=refeicao&refeicao=jantar", ""), http.StatusOK)
	itens, _ := v["itens"].([]any)
	if len(itens) != 1 || itens[0].(map[string]any)["id"] != jantar.String() {
		t.Errorf("rota com os três filtros = %v, quer só o jantar", v)
	}
}

// O filtro e o cursor valem juntos: a segunda página continua filtrada.
func TestFiltroComCursor(t *testing.T) {
	c := novo(t)
	c.encher(t, 55, ocorrido)
	c.refeicao(t, c.cuidadora, "almoco", "tudo", "", -10)
	tamanhos, todos := c.percorrer(t, registro.Filtro{Tipo: "diario"})
	if !slices.Equal(tamanhos, []int{50, 5}) || slices.ContainsFunc(todos, func(r registro.Registro) bool { return r.Tipo != "diario" }) {
		t.Fatalf("páginas = %v, quer 50 e 5, só com diário", tamanhos)
	}
}

// 23h30 em São Paulo já é o dia seguinte em UTC.
func TestDiaDoPaciente(t *testing.T) {
	c := novo(t)
	e := c.entrada("diario", `{"como_passou":"bem"}`)
	e.OcorridoEm = time.Date(2026, 12, 23, 2, 30, 0, 0, time.UTC)
	if _, _, err := registro.Registrar(t.Context(), c.pool, c.cuidadora, e, e.OcorridoEm); err != nil {
		t.Fatal(err)
	}
	p := c.pagina(t, registro.Filtro{Dia: "2026-12-22"})
	if len(p.Itens) != 1 || p.Itens[0].Dia != "2026-12-22" {
		t.Fatalf("dia 22 = %+v, quer o registro das 23h30", p.Itens)
	}
	if p := c.pagina(t, registro.Filtro{Dia: "2026-12-23"}); len(p.Itens) != 0 {
		t.Fatalf("dia 23 = %+v, quer vazio", p.Itens)
	}
}

func cursorCru(micros int64) string {
	b := binary.BigEndian.AppendUint64(nil, uint64(micros))
	id := uuid.New()
	return base64.RawURLEncoding.EncodeToString(append(b, id[:]...))
}

func TestCursorInvalido(t *testing.T) {
	c := novo(t)
	bom := cursorCru(ocorrido.UnixMicro())
	if _, err := c.linha(c.cuidadora, registro.Filtro{Cursor: bom}); err != nil {
		t.Fatalf("cenário: o cursor bem formado voltou %v", err)
	}
	for nome, cursor := range map[string]string{
		"texto solto": "abc", "fora do alfabeto": "'; DROP TABLE registros; --", "nulo": "\x00",
		"curto": bom[:28], "longo": bom + "AAAA", "com quebra de linha": bom[:8] + "\n" + bom[8:], "com enchimento": bom + "=",
		"antes do banco": cursorCru(math.MinInt64), "depois do banco": cursorCru(math.MaxInt64),
	} {
		if _, err := c.linha(c.cuidadora, registro.Filtro{Cursor: cursor}); !reflect.DeepEqual(err, invalido("cursor")) {
			t.Errorf("%s: err = %v, quer 422 com cursor", nome, err)
		}
		exigirErro(t, c.chamar(t, c.Responsavel, "GET", "?cursor="+url.QueryEscape(cursor), ""), 422, "entrada_invalida", "cursor")
	}
}

func TestConsultaInvalida(t *testing.T) {
	c := novo(t)
	for consulta, campo := range map[string]string{
		"dia=2026-02-30": "dia", "dia=22/12/2026": "dia", "dia=2026-12-22T00:00:00Z": "dia", "dia=": "dia",
		"tipo=Refeicao": "tipo", "tipo=%00": "tipo", "tipo=": "tipo", "tipo=dose&tipo=diario": "tipo",
		"refeicao=sesta": "refeicao", "refeicao=": "refeicao", "cursor=": "cursor",
		"autor=x": "autor", "tipo=%zz": "consulta",
	} {
		w := c.chamar(t, c.Responsavel, "GET", "?"+consulta, "")
		if v := lerCorpo(t, w, 422); v["codigo"] != "entrada_invalida" || v["detalhe"] != campo {
			t.Errorf("%s: %v, quer detalhe %s", consulta, v, campo)
		}
	}
}

// RF-02: nem a lista, nem a marca, nem o cursor cruzam a família.
func TestLinhaDeOutraFamilia(t *testing.T) {
	c := novo(t)
	f := testebanco.Familia(t, c.pool)
	alheia := cenario{FamiliaFicticia: f, pool: c.pool,
		cuidadora: acesso.Membro{Usuario: f.Cuidadoras[0], Paciente: f.Paciente, Papel: "cuidadora", Fuso: fusoSP}}
	meu := c.refeicao(t, c.cuidadora, "almoco", "tudo", "", 0)
	alheio := alheia.refeicao(t, alheia.cuidadora, "almoco", "nada", "", -10)
	alheia.encher(t, 60, ocorrido.Add(time.Hour))

	exigirMarcas(t, c.pagina(t, registro.Filtro{}), false, meu)
	cursor := alheia.pagina(t, registro.Filtro{}).ProximoCursor
	exigirMarcas(t, c.pagina(t, registro.Filtro{Cursor: *cursor}), false, meu)

	exigirErro(t, c.chamar(t, f.Responsavel, "GET", "", ""), 404, "nao_encontrado", "")
	exigirErro(t, c.chamar(t, c.Responsavel, "POST", "/"+alheio.String()+"/anular", `{"motivo":"Engano"}`), 404, "nao_encontrado", "")
	if c.anulado(t, alheio) {
		t.Error("o registro alheio foi anulado")
	}
}

// O segundo relato da dose sai com o conflito, e a dose válida sai sem.
func TestDoseNaLinha(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	valida := c.dar(t, c.cuidadora, r, dose.Dada, 5)
	recusa := c.dar(t, c.outra(), r, "recusada", 10)
	itens, _ := lerCorpo(t, c.chamar(t, c.Responsavel, "GET", "?tipo=dose", ""), http.StatusOK)["itens"].([]any)
	if len(itens) != 2 {
		t.Fatalf("itens = %v, quer 2", itens)
	}
	doseJSON := func(resultado, motivo string, quantidade any) map[string]any {
		return map[string]any{
			"prescricao_id": r.prescricao.String(), "remedio_id": r.remedio.String(), "remedio_nome": "Remédio fictício",
			"unidade": "comprimido", "prevista_para": "2026-12-22T11:00:00Z", "resultado": resultado,
			"quantidade": quantidade, "motivo": motivo, "local_aplicacao": nil,
		}
	}
	querRecusa := registroJSON(recusa, "dose", pessoaJSON(c.Cuidadoras[1], "Cuidadora Dois"), "2026-12-22T11:10:00Z", "", nil)
	querRecusa["dose"] = doseJSON("recusada", "Estava com enjoo", nil)
	querRecusa["conflito"] = map[string]any{"com": valida.String(), "resolucao": nil, "resolvido_por": nil, "resolvido_em": nil}
	exigirJSON(t, itens[0], querRecusa)
	querValida := registroJSON(valida, "dose", pessoaJSON(c.Cuidadoras[0], "Cuidadora Um"), "2026-12-22T11:05:00Z", "", nil)
	querValida["dose"] = doseJSON("dada", "", "1")
	exigirJSON(t, itens[1], querValida)

	// Anular a dose encerra o conflito, com quem resolveu e quando.
	c.anular(t, c.responsavel(), valida)
	conflito := c.pagina(t, registro.Filtro{}).Itens[0].Conflito
	if conflito == nil || conflito.Resolucao == nil || *conflito.Resolucao != "dose_anulada" || conflito.ResolvidoEm == nil ||
		!conflito.ResolvidoEm.Equal(agora) || conflito.ResolvidoPor == nil || conflito.ResolvidoPor.Nome != "Responsável Fictício" {
		t.Fatalf("conflito = %+v, quer dose_anulada pelo responsável", conflito)
	}
}

func envioJSON(id uuid.UUID, comeu string) string {
	return `{"id":"` + id.String() + `","tipo":"refeicao","ocorrido_em":"2026-01-05T15:40:00Z","dados":{"refeicao":"almoco","comeu":"` + comeu + `"},"texto":"Comeu devagar."}`
}

// RF-23: a rota grava com o autor da sessão e devolve o registro inteiro.
func TestRotaCriar(t *testing.T) {
	c := novo(t)
	id := uuid.New()
	quer := registroJSON(id, "refeicao", pessoaJSON(c.Cuidadoras[0], "Cuidadora Um"), "2026-01-05T15:40:00Z", "Comeu devagar.",
		map[string]any{"refeicao": "almoco", "comeu": "metade"})
	quer["dia"] = "2026-01-05"
	exigirJSON(t, lerCorpo(t, c.chamar(t, c.Cuidadoras[0], "POST", "", envioJSON(id, "metade")), http.StatusCreated), quer)
	// Repetir o envio devolve o gravado, com 200.
	exigirJSON(t, lerCorpo(t, c.chamar(t, c.Cuidadoras[0], "POST", "", envioJSON(id, "metade")), http.StatusOK), quer)
	// O mesmo id com outra resposta não passa por gravado.
	exigirErro(t, c.chamar(t, c.Cuidadoras[0], "POST", "", envioJSON(id, "nada")), 409, "id_em_uso", "id")
	exigirErro(t, c.chamar(t, c.Cuidadoras[1], "POST", "", envioJSON(id, "metade")), 409, "id_em_uso", "id")
	// O segundo relato já volta marcado.
	outro := lerCorpo(t, c.chamar(t, c.Responsavel, "POST", "", envioJSON(uuid.New(), "nada")), http.StatusCreated)
	if outro["divergente"] != true {
		t.Errorf("divergente = %v, quer true", outro["divergente"])
	}
	exigirErro(t, c.chamar(t, c.Cuidadoras[0], "POST", "", strings.Replace(envioJSON(uuid.New(), "tudo"), `"refeicao",`, `"dose",`, 1)), 422, "entrada_invalida", "tipo")
	exigirErro(t, c.chamar(t, c.Cuidadoras[0], "POST", "", strings.Replace(envioJSON(uuid.New(), "tudo"), `{`, `{"autor":"x",`, 1)), 422, "entrada_invalida", "autor")
}

func TestRotaAnular(t *testing.T) {
	c := novo(t)
	id := c.diario(t)
	caminho := "/" + id.String() + "/anular"
	exigirErro(t, c.chamar(t, c.Cuidadoras[1], "POST", caminho, `{"motivo":"Engano"}`), 403, "papel_insuficiente", "")
	exigirErro(t, c.chamar(t, c.Cuidadoras[0], "POST", caminho, `{}`), 422, "entrada_invalida", "motivo")
	exigirErro(t, c.chamar(t, c.Cuidadoras[0], "POST", caminho, `{"motivo":"Engano","autor":"x"}`), 422, "entrada_invalida", "autor")
	exigirErro(t, c.chamar(t, c.Cuidadoras[0], "POST", "/abc/anular", `{"motivo":"Engano"}`), 404, "nao_encontrado", "")

	v := lerCorpo(t, c.chamar(t, c.Cuidadoras[0], "POST", caminho, `{"motivo":"Engano"}`), http.StatusOK)
	anulacao, _ := v["anulacao"].(map[string]any)
	quando, _ := anulacao["anulado_em"].(string)
	if !strings.HasSuffix(quando, "Z") {
		t.Errorf("anulado_em = %q, quer instante em UTC", quando)
	}
	delete(anulacao, "anulado_em")
	quer := registroJSON(id, "diario", pessoaJSON(c.Cuidadoras[0], "Cuidadora Um"), "2026-12-22T15:40:00Z", "", map[string]any{"como_passou": "bem"})
	quer["anulacao"] = map[string]any{"autor": pessoaJSON(c.Cuidadoras[0], "Cuidadora Um"), "motivo": "Engano"}
	exigirJSON(t, v, quer)
	exigirErro(t, c.chamar(t, c.Cuidadoras[0], "POST", caminho, `{"motivo":"Engano"}`), 409, "registro_ja_anulado", "")
}

// As rotas de dose, de conflito e do resumo são de outros pacotes.
func TestRotasPublicadas(t *testing.T) {
	const base = "/api/pacientes/{paciente}/registros"
	var obtidas []string
	for _, rota := range registro.Rotas(nil) {
		obtidas = append(obtidas, rota.Metodo+" "+rota.Padrao)
		if rota.Publica || !slices.Equal(rota.Papeis, []string{"responsavel", "cuidadora"}) {
			t.Errorf("%s: papéis = %v", rota.Padrao, rota.Papeis)
		}
	}
	if quer := []string{"GET " + base, "POST " + base, "POST " + base + "/{registro}/anular", "GET /api/pacientes/{paciente}/resumo"}; !slices.Equal(obtidas, quer) {
		t.Fatalf("rotas = %v, quer %v", obtidas, quer)
	}
}

// O log leva o padrão da rota, e nunca o conteúdo, o filtro ou o id. A falha do
// banco também passa por aqui.
func TestLinhaForaDoLog(t *testing.T) {
	c := novo(t)
	var saida bytes.Buffer
	anterior := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&saida, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(anterior) })

	id := uuid.New()
	lerCorpo(t, c.chamarCom(t, &saida, c.Cuidadoras[0], "POST", "", envioJSON(id, "metade")), http.StatusCreated)
	lerCorpo(t, c.chamarCom(t, &saida, c.Cuidadoras[0], "GET", "?refeicao=almoco", ""), http.StatusOK)
	lerCorpo(t, c.chamarCom(t, &saida, c.Cuidadoras[0], "GET", "?cursor=segredo", ""), 422)
	lerCorpo(t, c.chamarCom(t, &saida, c.Cuidadoras[0], "POST", "/"+id.String()+"/anular", `{"motivo":"Troquei"}`), http.StatusOK)
	c.executar(t, `ALTER TABLE registros RENAME TO registros_fora`)
	lerCorpo(t, c.chamarCom(t, &saida, c.Cuidadoras[0], "GET", "?refeicao=almoco", ""), http.StatusInternalServerError)

	if !strings.Contains(saida.String(), "erro_interno") {
		t.Fatalf("o log não tem a falha: %s", saida.String())
	}
	for _, proibido := range []string{"almoco", "metade", "devagar", "segredo", "Troquei", id.String(), c.Paciente.String(), "Cuidadora"} {
		if strings.Contains(saida.String(), proibido) {
			t.Errorf("o log traz %q", proibido)
		}
	}
}
