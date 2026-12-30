package parada

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

const motivoFicticio = "O tratamento acabou"

func (c cenario) pedido() Pedido {
	return Pedido{ID: uuid.New(), Remedio: c.remedio, Motivo: motivoFicticio}
}

func (c cenario) pedirParada(ctx context.Context, m acesso.Membro, p Pedido, quando time.Time) (nova bool, err error) {
	err = banco.EmTransacao(ctx, c.pool, func(tx pgx.Tx) (err error) {
		nova, err = Parar(ctx, tx, m, p, func() time.Time { return quando })
		return err
	})
	return nova, err
}

// pararOK para o remédio e exige a parada nova.
func (c cenario) pararOK(t *testing.T, m acesso.Membro, p Pedido) {
	t.Helper()
	if nova, err := c.pedirParada(t.Context(), m, p, paradoEm); err != nil || !nova {
		t.Fatalf("parar = nova %v, erro %v, esperado uma parada nova", nova, err)
	}
}

// exigirRepetida confere que o pedido volta sem erro, sem parada nova e sem gravar nada.
func (c cenario) exigirRepetida(t *testing.T, m acesso.Membro, p Pedido, quando time.Time) {
	t.Helper()
	antes := c.retrato(t)
	if nova, err := c.pedirParada(t.Context(), m, p, quando); err != nil || nova {
		t.Errorf("repetir = nova %v, erro %v, esperado nenhuma nova", nova, err)
	}
	if depois := c.retrato(t); depois != antes {
		t.Errorf("a repetição alterou o banco:\n%s\nantes:\n%s", depois, antes)
	}
}

// exigirParadaUnica confere que o remédio tem só a parada do pedido, com um histórico e um
// aviso para cada pessoa da equipe, menos o autor.
func (c cenario) exigirParadaUnica(t *testing.T, autor uuid.UUID, p Pedido) {
	t.Helper()
	for oque, caso := range map[string]struct {
		quer int
		sql  string
		args []any
	}{
		"paradas do remédio": {1, `SELECT count(*) FROM paradas WHERE remedio_id = $1`, []any{c.remedio}},
		"paradas abertas do autor": {1, `SELECT count(*) FROM paradas
			WHERE id = $1 AND autor_id = $2 AND voltou_em IS NULL`, []any{p.ID, autor}},
		"linhas no histórico": {1, `SELECT count(*) FROM alteracoes WHERE remedio_id = $1`, []any{c.remedio}},
		"avisos de parada":    {3, `SELECT count(*) FROM notificacoes WHERE paciente_id = $1`, []any{c.Paciente}},
		"avisos ao autor":     {0, `SELECT count(*) FROM notificacoes WHERE destinatario_id = $1`, []any{autor}},
	} {
		if n := c.contar(t, caso.sql, caso.args...); n != caso.quer {
			t.Errorf("%s = %d, esperado %d", oque, n, caso.quer)
		}
	}
	if ids := c.emVigor(t); len(ids) != 0 {
		t.Errorf("em vigor com o remédio parado = %v", ids)
	}
}

// disputar segura a trava do remédio até as ações esperarem por ela, na ordem dada, e então
// solta. O PostgreSQL atende dois em espera na ordem de chegada.
func (c cenario) disputar(t *testing.T, antesDeSoltar func(pgx.Tx) error, acoes ...func()) {
	t.Helper()
	dona, err := c.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = dona.Rollback(context.Background()) }()
	if _, err := dona.Exec(t.Context(), `SELECT 1 FROM remedios WHERE id = $1 FOR UPDATE`, c.remedio); err != nil {
		t.Fatal(err)
	}
	var espera sync.WaitGroup
	for i, acao := range acoes {
		espera.Go(acao)
		c.esperarTravas(t, i+1)
	}
	if antesDeSoltar != nil {
		if err := antesDeSoltar(dona); err != nil {
			t.Fatal(err)
		}
	}
	if err := dona.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	espera.Wait()
}

// RF-39: as doses se encerram e a reposição fica dispensada. O estoque não muda.
func TestParar(t *testing.T) {
	c := novoCenario(t)
	c.executar(t, `INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, autor_id)
		VALUES ($1, $2, $3, 7.5, 'entrada', $4, $5)`, uuid.New(), c.Paciente, c.remedio, paradoEm.Add(-time.Hour), c.Responsavel)
	c.executar(t, `INSERT INTO embalagens_abertas (id, paciente_id, remedio_id, aberta_em, vence_em, autor_id)
		VALUES ($1, $2, $3, $4, '2026-03-04', $5)`, uuid.New(), c.Paciente, c.remedio, paradoEm.Add(-time.Hour), c.Responsavel)
	reposicao := uuid.New()
	c.executar(t, `INSERT INTO reposicoes (id, paciente_id, remedio_id) VALUES ($1, $2, $3)`, reposicao, c.Paciente, c.remedio)
	estoque := func() (s string) {
		t.Helper()
		err := c.pool.QueryRow(t.Context(), `SELECT concat_ws(E'\n', (SELECT json_agg(x) FROM movimentos_estoque x),
			(SELECT json_agg(x) FROM embalagens_abertas x))`).Scan(&s)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	antes := estoque()
	p := c.pedido()
	c.pararOK(t, c.cuidadora(), p)

	c.exigirParadaUnica(t, c.Cuidadoras[0], p)
	if n := c.contar(t, `SELECT count(*) FROM paradas WHERE id = $1 AND paciente_id = $2 AND motivo = $3 AND parado_em = $4`,
		p.ID, c.Paciente, p.Motivo, paradoEm); n != 1 {
		t.Error("a parada não guardou o motivo e a hora")
	}
	if n := c.contar(t, `SELECT count(*) FROM prescricoes WHERE id = $1 AND encerrada_em = $2 AND parada_id = $3`,
		c.prescricao, paradoEm, p.ID); n != 1 {
		t.Error("a prescrição não foi encerrada pela parada, na hora dela")
	}
	if n := c.contar(t, `SELECT count(*) FROM reposicoes WHERE id = $1 AND situacao = 'dispensada'`, reposicao); n != 1 {
		t.Error("a reposição em curso não foi dispensada")
	}
	if n := c.contar(t, `SELECT count(*) FROM reposicoes`); n != 1 {
		t.Errorf("reposições = %d, esperado só a dispensada", n)
	}
	if depois := estoque(); depois != antes {
		t.Errorf("o estoque mudou:\n%s\nantes:\n%s", depois, antes)
	}
}

// RF-39 e RF-58. Às 22h em São Paulo já é o dia seguinte em UTC: a que termina hoje ainda vale.
func TestPararEncerraFutura(t *testing.T) {
	c := novoCenario(t)
	noite := time.Date(2026, time.March, 3, 1, 0, 0, 0, time.UTC)
	trocadaEm := paradoEm.Add(-time.Hour)
	trocada, futura, terminaHoje, terminada := c.prescrever(t, &trocadaEm), c.prescrever(t, nil), c.prescrever(t, nil), c.prescrever(t, nil)
	c.executar(t, `UPDATE prescricoes SET inicio = '2026-03-03' WHERE id = $1`, futura)
	c.executar(t, `UPDATE prescricoes SET fim = '2026-03-02' WHERE id = $1`, terminaHoje)
	c.executar(t, `UPDATE prescricoes SET fim = '2026-03-01' WHERE id = $1`, terminada)
	outra := cenarioEm(t, c.pool) // outro remédio, de outra família
	autor, p := c.responsavel(), c.pedido()
	fuso, err := time.LoadLocation("America/Sao_Paulo")
	if err != nil {
		t.Fatal(err)
	}
	autor.Fuso = fuso
	if nova, err := c.pedirParada(t.Context(), autor, p, noite); err != nil || !nova {
		t.Fatalf("parar = nova %v, erro %v", nova, err)
	}

	for nome, id := range map[string]uuid.UUID{"ativa": c.prescricao, "futura": futura, "que termina hoje": terminaHoje} {
		if c.contar(t, `SELECT count(*) FROM prescricoes WHERE id = $1 AND parada_id = $2 AND encerrada_em = $3`, id, p.ID, noite) != 1 {
			t.Errorf("a prescrição %s não foi encerrada pela parada", nome)
		}
	}
	if c.contar(t, `SELECT count(*) FROM prescricoes WHERE id = $1 AND parada_id IS NULL AND encerrada_em = $2`, trocada, trocadaEm) != 1 {
		t.Error("a já trocada foi alterada")
	}
	if c.contar(t, `SELECT count(*) FROM prescricoes WHERE id = $1 AND parada_id IS NULL AND encerrada_em IS NULL`, terminada) != 1 {
		t.Error("a já terminada foi alterada")
	}
	if ids := outra.emVigor(t); !slices.Equal(ids, []uuid.UUID{outra.prescricao}) {
		t.Errorf("em vigor no outro remédio = %v, esperado %v", ids, outra.prescricao)
	}
}

// RF-51: o envio atrasado não para de novo o remédio que já voltou.
func TestPararRepetido(t *testing.T) {
	pool := testebanco.Novo(t)
	depois := paradoEm.Add(2 * time.Hour)
	for nome, voltar := range map[string]func(cenario, uuid.UUID) error{
		"ainda parado": func(cenario, uuid.UUID) error { return nil },
		"depois de desfeita": func(c cenario, id uuid.UUID) error {
			return c.desfazer(t.Context(), c.cuidadora(), c.remedio, id, false, paradoEm.Add(time.Hour))
		},
		"depois da volta com dose nova": func(c cenario, id uuid.UUID) error {
			return c.voltar(t.Context(), c.cuidadora(), c.remedio, id, false, paradoEm.Add(time.Hour))
		},
	} {
		t.Run(nome, func(t *testing.T) {
			c := cenarioEm(t, pool)
			p := c.pedido()
			c.pararOK(t, c.responsavel(), p)
			if err := voltar(c, p.ID); err != nil {
				t.Fatal(err)
			}
			c.exigirRepetida(t, c.responsavel(), p, depois)
			// O motivo só é conferido em quem grava.
			p.Motivo = ""
			c.exigirRepetida(t, c.responsavel(), p, depois)
		})
	}
}

// RF-51: outro id, do mesmo autor ou de outra pessoa, fica com a parada que existe.
func TestPararJaParado(t *testing.T) {
	c := novoCenario(t)
	p := c.pedido()
	c.pararOK(t, c.responsavel(), p)
	for _, m := range []acesso.Membro{c.responsavel(), c.cuidadora()} {
		c.exigirRepetida(t, m, c.pedido(), paradoEm.Add(time.Hour))
		semMotivo := c.pedido()
		semMotivo.Motivo = ""
		c.exigirRepetida(t, m, semMotivo, paradoEm.Add(time.Hour))
	}
	c.exigirParadaUnica(t, c.Responsavel, p)
}

// RF-51: quem chega primeiro para. O segundo volta sem erro e sem gravar.
func TestPararConcorrente(t *testing.T) {
	pool := testebanco.Novo(t)
	for nome, caso := range map[string]struct{ cuidadoraAntes, mesmoPedido bool }{
		"o responsável chega antes":  {false, false},
		"a cuidadora chega antes":    {true, false},
		"o mesmo pedido, duas vezes": {false, true},
	} {
		t.Run(nome, func(t *testing.T) {
			c := cenarioEm(t, pool)
			membros := []acesso.Membro{c.responsavel(), c.cuidadora()}
			pedidos := []Pedido{c.pedido(), c.pedido()}
			if caso.cuidadoraAntes {
				slices.Reverse(membros)
			}
			if caso.mesmoPedido {
				membros[1], pedidos[1] = membros[0], pedidos[0]
			}
			var novas [2]bool
			var erros [2]error
			var acoes []func()
			for i := range pedidos {
				acoes = append(acoes, func() { novas[i], erros[i] = c.pedirParada(t.Context(), membros[i], pedidos[i], paradoEm) })
			}
			c.disputar(t, nil, acoes...)
			if erros != [2]error{} || novas != [2]bool{true, false} {
				t.Fatalf("novas = %v, erros = %v, esperado só a primeira nova", novas, erros)
			}
			c.exigirParadaUnica(t, membros[0].Usuario, pedidos[0])
		})
	}
}

// RF-63, no lado da parada: a prescrição gravada durante a espera também se encerra.
func TestPararAlcancaPrescricaoDaEspera(t *testing.T) {
	c := novoCenario(t)
	p, durante := c.pedido(), uuid.New()
	var nova bool
	var erro error
	c.disputar(t, func(tx pgx.Tx) error {
		_, err := tx.Exec(t.Context(), `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, autor_id)
			VALUES ($1, $2, $3, $1, 'fixa', 1, '{20:00}', '2026-03-02', $4)`, durante, c.Paciente, c.remedio, c.Responsavel)
		return err
	}, func() { nova, erro = c.pedirParada(t.Context(), c.cuidadora(), p, paradoEm) })
	if erro != nil || !nova {
		t.Fatalf("parar = nova %v, erro %v", nova, erro)
	}
	if n := c.contar(t, `SELECT count(*) FROM prescricoes WHERE id = $1 AND parada_id = $2`, durante, p.ID); n != 1 {
		t.Error("a prescrição gravada durante a espera não foi encerrada pela parada")
	}
	c.exigirParadaUnica(t, c.Cuidadoras[0], p)
}

// A parada que esperou a trava guarda a hora em que a obteve.
func TestPararLeRelogioDepoisDaTrava(t *testing.T) {
	c := novoCenario(t)
	lido := 0
	err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) error {
		_, err := Parar(t.Context(), tx, c.responsavel(), c.pedido(), func() time.Time {
			lido++
			// Outra conexão só trava a linha se o Parar ainda não a travou.
			if _, err := c.pool.Exec(t.Context(), `SELECT 1 FROM remedios WHERE id = $1 FOR UPDATE NOWAIT`, c.remedio); err == nil {
				t.Error("o relógio foi lido antes da trava")
			}
			return paradoEm
		})
		return err
	})
	if err != nil || lido != 1 {
		t.Fatalf("erro = %v, leituras do relógio = %d, esperado 1", err, lido)
	}
}

// RF-51: o id de outra pessoa, de outro remédio ou de outra família é recusado, e o erro não
// diz nada da parada achada.
func TestPararIdDeOutro(t *testing.T) {
	pool := testebanco.Novo(t)
	c, alheio := cenarioEm(t, pool), cenarioEm(t, pool)
	// A mesma pessoa está nas duas famílias, então só o remédio separa os pedidos.
	c.executar(t, `INSERT INTO membros (paciente_id, usuario_id, papel) VALUES ($1, $2, 'cuidadora')`, alheio.Paciente, c.Responsavel)
	p, daOutraFamilia := c.pedido(), alheio.pedido()
	c.pararOK(t, c.responsavel(), p)
	alheio.pararOK(t, alheio.membro(c.Responsavel, "cuidadora"), daOutraFamilia)
	emUso := c.novoRemedio(t, "Outro fictício")
	antes := c.retrato(t)
	for nome, caso := range map[string]struct {
		m           acesso.Membro
		id, remedio uuid.UUID
	}{
		"outra pessoa, remédio parado":     {c.cuidadora(), p.ID, c.remedio},
		"outro remédio":                    {c.responsavel(), p.ID, emUso},
		"outra família, mesma pessoa":      {c.responsavel(), daOutraFamilia.ID, emUso},
		"outra família, outra pessoa":      {c.cuidadora(), daOutraFamilia.ID, emUso},
		"outra família, remédio já parado": {c.responsavel(), daOutraFamilia.ID, c.remedio},
	} {
		t.Run(nome, func(t *testing.T) {
			nova, err := c.pedirParada(t.Context(), caso.m, Pedido{ID: caso.id, Remedio: caso.remedio, Motivo: motivoFicticio}, paradoEm.Add(time.Hour))
			c.conferirRecusa(t, antes, err, http.StatusConflict, "id_em_uso")
			// O texto do erro é o que chega ao log.
			if nova || err.Error() != "id_em_uso" {
				t.Errorf("nova = %v, erro = %q", nova, err)
			}
		})
	}
}

// O id gravado por outra família durante o pedido só aparece na inserção.
func TestPararIdDeOutroAoMesmoTempo(t *testing.T) {
	pool := testebanco.Novo(t)
	c, alheio := cenarioEm(t, pool), cenarioEm(t, pool)
	p := c.pedido()
	dona, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = dona.Rollback(context.Background()) }()
	n, err := repository.New(dona).ParadaInserir(t.Context(), repository.ParadaInserirParams{
		ID: p.ID, PacienteID: alheio.Paciente, RemedioID: alheio.remedio, AutorID: alheio.Responsavel, Motivo: motivoFicticio, ParadoEm: paradoEm,
	})
	if err != nil || n != 1 {
		t.Fatalf("parada da outra família = %d, %v", n, err)
	}
	var erro error
	var espera sync.WaitGroup
	espera.Go(func() { _, erro = c.pedirParada(t.Context(), c.responsavel(), p, paradoEm) })
	c.esperarTravas(t, 1)
	if err := dona.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	espera.Wait()
	c.conferirRecusa(t, c.retrato(t), erro, http.StatusConflict, "id_em_uso")
	if erro.Error() != "id_em_uso" {
		t.Errorf("erro = %q", erro)
	}
	if n := c.contar(t, `SELECT (SELECT count(*) FROM paradas WHERE paciente_id = $1) + (SELECT count(*) FROM alteracoes WHERE paciente_id = $1)
		+ (SELECT count(*) FROM notificacoes WHERE paciente_id = $1)`, c.Paciente); n != 0 {
		t.Errorf("linhas gravadas pela recusa = %d, esperado 0", n)
	}
	if ids := c.emVigor(t); !slices.Equal(ids, []uuid.UUID{c.prescricao}) {
		t.Errorf("em vigor = %v, esperado %v", ids, c.prescricao)
	}
}

// RF-52: a recusa vem antes da primeira gravação, mesmo para quem lê na mesma transação.
func TestPararSemMotivo(t *testing.T) {
	c := novoCenario(t)
	antes := c.retrato(t)
	for nome, motivo := range map[string]string{
		"vazio": "", "só espaço": " \t\n", "espaço sem quebra": "\u00a0", "longo demais": strings.Repeat("é", 501), "caractere nulo": "a\x00b",
	} {
		t.Run(nome, func(t *testing.T) {
			p := c.pedido()
			p.Motivo = motivo
			err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) error {
				_, erro := Parar(t.Context(), tx, c.responsavel(), p, func() time.Time { return paradoEm })
				var n int
				if err := tx.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM paradas) + (SELECT count(*) FROM alteracoes)`).Scan(&n); err != nil {
					t.Errorf("a recusa abortou a transação: %v", err)
				} else if n != 0 {
					t.Errorf("linhas gravadas antes da recusa = %d", n)
				}
				return erro
			})
			w := httptest.NewRecorder()
			web.Adaptar(func(http.ResponseWriter, *http.Request) error { return err }).
				ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/", nil))
			var corpo struct{ Codigo, Detalhe string }
			_ = json.Unmarshal(w.Body.Bytes(), &corpo)
			if w.Code != http.StatusUnprocessableEntity || corpo.Codigo != "entrada_invalida" || corpo.Detalhe != "motivo" {
				t.Errorf("resposta = %d %+v (%v), esperado 422 entrada_invalida com motivo", w.Code, corpo, err)
			}
			if depois := c.retrato(t); depois != antes {
				t.Errorf("a recusa alterou o banco:\n%s\nantes:\n%s", depois, antes)
			}
		})
	}
	t.Run("no limite", func(t *testing.T) {
		p := c.pedido()
		p.Motivo = strings.Repeat("é", 500)
		c.pararOK(t, c.responsavel(), p)
	})
}

// RF-52
func TestPararNoHistorico(t *testing.T) {
	c := novoCenario(t)
	c.pararOK(t, c.cuidadora(), c.pedido())
	var (
		autor, item  uuid.UUID
		motivo, tipo string
		antigo, novo map[string]*string
	)
	err := c.pool.QueryRow(t.Context(), `SELECT autor_id, item_id, motivo, item_tipo, valor_antigo, valor_novo
		FROM alteracoes WHERE remedio_id = $1`, c.remedio).Scan(&autor, &item, &motivo, &tipo, &antigo, &novo)
	if err != nil {
		t.Fatal(err)
	}
	if autor != c.Cuidadoras[0] || item != c.remedio || motivo != motivoFicticio || tipo != "remedio" {
		t.Errorf("histórico = autor %v, item %v, motivo %q, tipo %q", autor, item, motivo, tipo)
	}
	if v, tem := antigo["parado_em"]; len(antigo) != 1 || !tem || v != nil {
		t.Errorf("valor antigo = %v, esperado parado_em presente e nulo", antigo)
	}
	if v := novo["parado_em"]; len(novo) != 1 || v == nil || *v != "2026-03-02T13:00:00Z" {
		t.Errorf("valor novo = %v", novo)
	}
}

// RF-53: a cuidadora é a autora, porque só a alteração dela geraria `prescricao_alterada`.
func TestPararAvisa(t *testing.T) {
	c := novoCenario(t)
	c.executar(t, `UPDATE membros SET situacao = 'removido' WHERE usuario_id = $1`, c.Cuidadoras[2])
	p := c.pedido()
	c.pararOK(t, c.cuidadora(), p)
	for pessoa, esperado := range map[uuid.UUID]int{
		c.Responsavel: 1, c.Cuidadoras[0]: 0, c.Cuidadoras[1]: 1, c.Cuidadoras[2]: 0,
	} {
		// O assunto é o fim da chave: o id da parada, sem nome de ninguém.
		n := c.contar(t, `SELECT count(*) FROM notificacoes WHERE paciente_id = $1 AND destinatario_id = $2
			AND tipo = 'remedio_parado' AND chave LIKE '%:' || $3::text`, c.Paciente, pessoa, p.ID.String())
		if n != esperado {
			t.Errorf("avisos de parada a %v = %d, esperado %d", pessoa, n, esperado)
		}
	}
	if n := c.contar(t, `SELECT count(*) FROM notificacoes WHERE tipo <> 'remedio_parado'`); n != 0 {
		t.Errorf("outros avisos = %d, esperado 0", n)
	}
}

func TestPararOutraFamilia(t *testing.T) {
	pool := testebanco.Novo(t)
	c, alheio := cenarioEm(t, pool), cenarioEm(t, pool)
	antes := c.retrato(t)
	for nome, remedio := range map[string]uuid.UUID{"de outra família": alheio.remedio, "que não existe": uuid.New()} {
		t.Run(nome, func(t *testing.T) {
			p := c.pedido()
			p.Remedio = remedio
			_, err := c.pedirParada(t.Context(), c.responsavel(), p, paradoEm)
			c.conferirRecusa(t, antes, err, http.StatusNotFound, "nao_encontrado")
		})
	}
}
