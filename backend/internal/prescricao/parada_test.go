package prescricao

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/parada"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

// cenarioParado é um remédio com uma prescrição, parado há uma hora pelo responsável.
type cenarioParado struct {
	cenario
	antiga, parada uuid.UUID
}

func paradoNoBanco(t *testing.T, pool *pgxpool.Pool) cenarioParado {
	t.Helper()
	c := cenarioParado{cenario: cenarioEm(t, pool)}
	c.antiga = c.criar(t, time.Now().Add(-48*time.Hour), fixa("1", "08:00"))
	c.parada = c.pararHa(t, c.remedio, time.Hour)
	return c
}

func (c cenario) pararHa(t *testing.T, remedio uuid.UUID, ha time.Duration) uuid.UUID {
	t.Helper()
	return testebanco.Parada(t, c.pool, testebanco.NovaParada{
		Paciente: c.Paciente, Remedio: remedio, Autor: c.Responsavel, Em: time.Now().Add(-ha),
	})
}

func (c cenarioParado) desfazer(ctx context.Context) error {
	return banco.EmTransacao(ctx, c.pool, func(tx pgx.Tx) error {
		return parada.Desfazer(ctx, tx, c.responsavel(), c.remedio, c.parada, false, time.Now)
	})
}

// corpoDaDoseNova é o corpo da volta. Em `troca`, valor nil tira o campo.
func corpoDaDoseNova(t *testing.T, id, daParada uuid.UUID, troca map[string]any) string {
	t.Helper()
	corpo := map[string]any{
		"id": id, "parada": daParada, "tipo": "fixa", "quantidade": "1", "horarios": []string{"08:00", "20:00"},
	}
	maps.Copy(corpo, troca)
	maps.DeleteFunc(corpo, func(_ string, v any) bool { return v == nil })
	bruto, err := json.Marshal(corpo)
	if err != nil {
		t.Fatal(err)
	}
	return string(bruto)
}

func rotaDaNova(remedio uuid.UUID) string { return "/remedios/" + remedio.String() + "/prescricoes" }

func rotaDaPrescricao(id uuid.UUID, acao string) string {
	return "/prescricoes/" + id.String() + "/" + acao
}

// exigirGravada não mostra o corpo da resposta, porque ele traz o nome do autor.
func exigirGravada(t *testing.T, w *httptest.ResponseRecorder, status int, id uuid.UUID) contrato {
	t.Helper()
	if w.Code != status {
		t.Fatalf("resposta = %d %s, esperado %d", w.Code, codigoDe(w), status)
	}
	var p contrato
	if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.ID != id {
		t.Fatalf("prescrição = %v, esperado %v", p.ID, id)
	}
	return p
}

// codigoDe devolve vazio quando a resposta não é um erro da API.
func codigoDe(w *httptest.ResponseRecorder) string {
	var e struct{ Codigo string }
	_ = json.Unmarshal(w.Body.Bytes(), &e)
	return e.Codigo
}

func (c cenario) quantas(t *testing.T, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := c.pool.QueryRow(t.Context(), sql, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// exigirAtivas confere as prescrições do remédio que não estão encerradas. Nenhum caso
// espera mais de uma, então a ordem não importa.
func (c cenario) exigirAtivas(t *testing.T, esperadas ...uuid.UUID) {
	t.Helper()
	linhas, err := c.pool.Query(t.Context(), `SELECT id FROM prescricoes WHERE remedio_id = $1 AND encerrada_em IS NULL`, c.remedio)
	if err != nil {
		t.Fatal(err)
	}
	ids, err := pgx.CollectRows(linhas, pgx.RowTo[uuid.UUID])
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(ids, esperadas) {
		t.Errorf("prescrições ativas = %v, esperado %v", ids, esperadas)
	}
}

// retrato guarda, por tabela, tudo o que a volta pode alterar, em todas as famílias.
func (c cenario) retrato(t *testing.T) map[string]string {
	t.Helper()
	r := map[string]string{}
	for _, tabela := range []string{"paradas", "prescricoes", "alteracoes", "notificacoes", "reposicoes"} {
		var linhas string
		sql := `SELECT coalesce(json_agg(x ORDER BY x.id)::text, '') FROM ` + pgx.Identifier{tabela}.Sanitize() + ` x`
		if err := c.pool.QueryRow(t.Context(), sql).Scan(&linhas); err != nil {
			t.Fatal(err)
		}
		r[tabela] = linhas
	}
	return r
}

// exigirIntacto diz só o nome da tabela alterada, porque o conteúdo dela leva nomes.
func (c cenario) exigirIntacto(t *testing.T, antes map[string]string) {
	t.Helper()
	for tabela, linhas := range c.retrato(t) {
		if linhas != antes[tabela] {
			t.Errorf("a tabela %s foi alterada", tabela)
		}
	}
}

// exigirAvisos compara quem recebeu o tipo, com uma linha para cada pessoa.
func (c cenario) exigirAvisos(t *testing.T, tipo string, esperados ...uuid.UUID) {
	t.Helper()
	linhas, err := c.pool.Query(t.Context(), `SELECT destinatario_id::text FROM notificacoes WHERE paciente_id = $1 AND tipo = $2`, c.Paciente, tipo)
	if err != nil {
		t.Fatal(err)
	}
	obtidos, err := pgx.CollectRows(linhas, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	certos := []string{}
	for _, id := range esperados {
		certos = append(certos, id.String())
	}
	slices.Sort(obtidos)
	slices.Sort(certos)
	if !slices.Equal(obtidos, certos) {
		t.Errorf("destinatários de %s = %v, esperado %v", tipo, obtidos, certos)
	}
}

func (c cenario) equipeMenos(autor uuid.UUID) []uuid.UUID {
	todos := append([]uuid.UUID{c.Responsavel}, c.Cuidadoras[:]...)
	return slices.DeleteFunc(todos, func(id uuid.UUID) bool { return id == autor })
}

// exigirFimDaParada confere a linha da parada, o histórico da volta e o push, que são
// os mesmos na dose nova e no desfazer (RF-52 e RF-53).
func (c cenarioParado) exigirFimDaParada(t *testing.T, autor uuid.UUID, desfeita bool) {
	t.Helper()
	if n := c.quantas(t, `SELECT count(*) FROM paradas WHERE id = $1 AND voltou_em > parado_em AND voltou_por = $2 AND desfeita = $3`,
		c.parada, autor, desfeita); n != 1 {
		t.Errorf("a parada não guardou a volta com o autor e desfeita = %v", desfeita)
	}
	if n := c.quantas(t, `SELECT count(*) FROM alteracoes WHERE remedio_id = $1 AND motivo = 'voltou a ser usado'`, c.remedio); n != 1 {
		t.Errorf("voltas no histórico = %d, esperado 1", n)
	}
	if n := c.quantas(t, `SELECT count(*) FROM alteracoes a JOIN paradas d ON d.id = $2
		WHERE a.remedio_id = $1 AND a.motivo = 'voltou a ser usado' AND a.item_tipo = 'remedio' AND a.item_id = $1 AND a.autor_id = $3
		AND (a.valor_antigo->>'parado_em')::timestamptz = d.parado_em AND a.valor_novo = '{"parado_em": null}'`,
		c.remedio, c.parada, autor); n != 1 {
		t.Error("a volta no histórico não tem o item, o autor ou os valores da spec")
	}
	c.exigirAvisos(t, "remedio_voltou", c.equipeMenos(autor)...)
	c.exigirAvisos(t, "prescricao_alterada")
}

// exigirVoltaComDose confere no banco tudo o que a volta com dose nova grava, uma vez só.
func (c cenarioParado) exigirVoltaComDose(t *testing.T, autor, nova uuid.UUID) {
	t.Helper()
	c.exigirFimDaParada(t, autor, false)
	c.exigirAtivas(t, nova)
	if n := c.quantas(t, `SELECT count(*) FROM prescricoes p JOIN paradas d ON d.id = $2
		WHERE p.id = $1 AND p.criada_em > d.parado_em AND p.parada_id IS NULL AND p.autor_id = $3`, nova, c.parada, autor); n != 1 {
		t.Error("a prescrição nova não nasceu depois da parada, livre dela e com o autor da volta")
	}
	if n := c.quantas(t, `SELECT count(*) FROM prescricoes WHERE id = $1 AND encerrada_em IS NOT NULL AND parada_id = $2`, c.antiga, c.parada); n != 1 {
		t.Error("a volta alterou a prescrição que a parada encerrou")
	}
	if n := c.quantas(t, `SELECT count(*) FROM alteracoes WHERE item_tipo = 'prescricao' AND item_id = $1 AND motivo = 'cadastro'
		AND valor_antigo IS NULL AND autor_id = $2`, nova, autor); n != 1 {
		t.Errorf("cadastros da dose no histórico = %d, esperado 1", n)
	}
	// O cadastro da antiga, a volta e o cadastro da nova.
	if n := c.quantas(t, `SELECT count(*) FROM alteracoes WHERE remedio_id = $1`, c.remedio); n != 3 {
		t.Errorf("linhas no histórico = %d, esperado 3", n)
	}
}

// gravarParada faz a parte da rota de parar que toca a parada e as prescrições.
func (c cenario) gravarParada(ctx context.Context, tx pgx.Tx, id uuid.UUID, quando time.Time) error {
	q := repository.New(tx)
	n, err := q.ParadaInserir(ctx, repository.ParadaInserirParams{
		ID: id, PacienteID: c.Paciente, RemedioID: c.remedio, AutorID: c.Responsavel, Motivo: "motivo fictício", ParadoEm: quando,
	})
	if err != nil {
		return err
	}
	if n != 1 {
		return errors.New("a parada não foi gravada")
	}
	_, err = q.ParadaEncerrarPrescricoes(ctx, repository.ParadaEncerrarPrescricoesParams{
		Agora: quando, ParadaID: id, PacienteID: c.Paciente, RemedioID: c.remedio, Hoje: diaCivil(quando, saoPaulo),
	})
	return err
}

// disputar segura a trava do remédio até todas as ações esperarem por ela, na ordem dada,
// e então solta. `antesDeSoltar` executa na transação que segura a trava.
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

// envio prepara o pedido fora da goroutine, porque a sessão usa t.Fatal.
func (c cenario) envio(t *testing.T, h http.Handler, usuario uuid.UUID, rota, corpo string) (func(), *httptest.ResponseRecorder) {
	t.Helper()
	r, w := c.requisicao(t, usuario, rota, corpo), httptest.NewRecorder()
	return func() { h.ServeHTTP(w, r) }, w
}

// RF-47, RF-52 e RF-53. Os dois papéis podem voltar.
func TestVoltarComDoseNova(t *testing.T) {
	pool := testebanco.Novo(t)
	h := api(t, pool)
	for papel, autorDe := range map[string]func(cenarioParado) uuid.UUID{
		"responsavel": func(c cenarioParado) uuid.UUID { return c.Responsavel },
		"cuidadora":   func(c cenarioParado) uuid.UUID { return c.Cuidadoras[0] },
	} {
		t.Run(papel, func(t *testing.T) {
			c := paradoNoBanco(t, pool)
			c.exigirAtivas(t)
			autor, nova := autorDe(c), uuid.New()
			p := exigirGravada(t, c.pedir(t, h, autor, rotaDaNova(c.remedio), corpoDaDoseNova(t, nova, c.parada, nil)), 201, nova)
			if p.RemedioID != c.remedio || p.TemAnterior || p.EncerradaEm != nil || !slices.Equal(p.Horarios, []string{"08:00", "20:00"}) {
				t.Error("a resposta não é a prescrição nova, em vigor e sem anterior")
			}
			c.exigirVoltaComDose(t, autor, nova)
		})
	}
}

// RF-47: a recusa antes da transação e a de dentro dela deixam o remédio parado.
func TestVoltarComDoseInvalida(t *testing.T) {
	c := paradoNoBanco(t, testebanco.Novo(t))
	h := api(t, c.pool)
	antes := c.retrato(t)
	for campo, troca := range map[string]map[string]any{
		"quantidade": {"quantidade": "0"},
		// O último dia no passado só aparece dentro da transação, ao gravar a dose.
		"fim":           {"fim": time.Now().In(saoPaulo).AddDate(0, 0, -2).Format(time.DateOnly)},
		"parada":        {"parada": "nao-e-id"},
		"parada zerada": {"parada": uuid.Nil},
		"confirma_nome": {"confirma_nome": "sim"},
	} {
		t.Run(campo, func(t *testing.T) {
			w := c.pedir(t, h, c.Cuidadoras[0], rotaDaNova(c.remedio), corpoDaDoseNova(t, uuid.New(), c.parada, troca))
			conferirErro(t, w, 422, "entrada_invalida", strings.Fields(campo)[0])
			c.exigirIntacto(t, antes)
			c.exigirAtivas(t)
		})
	}
}

// RF-62: o envio repetido vem antes de todas as outras regras.
func TestVoltarReenvio(t *testing.T) {
	c := paradoNoBanco(t, testebanco.Novo(t))
	h := api(t, c.pool)
	nova := uuid.New()
	rota, corpo := rotaDaNova(c.remedio), corpoDaDoseNova(t, nova, c.parada, nil)
	primeira := c.pedir(t, h, c.Cuidadoras[0], rota, corpo)
	exigirGravada(t, primeira, 201, nova)
	c.exigirVoltaComDose(t, c.Cuidadoras[0], nova)

	antes := c.retrato(t)
	repetida := c.pedir(t, h, c.Cuidadoras[0], rota, corpo)
	exigirGravada(t, repetida, 200, nova)
	if repetida.Body.String() != primeira.Body.String() {
		t.Error("o reenvio não devolveu a prescrição gravada")
	}
	c.exigirIntacto(t, antes)

	// O id decide o reenvio, mesmo com outra parada no pedido.
	exigirGravada(t, c.pedir(t, h, c.Cuidadoras[0], rota, corpoDaDoseNova(t, nova, uuid.New(), nil)), 200, nova)
	c.exigirIntacto(t, antes)

	// O mesmo id de outra autora não é reenvio.
	conferirErro(t, c.pedir(t, h, c.Cuidadoras[1], rota, corpo), 409, "id_em_uso", "")
	c.exigirIntacto(t, antes)

	// Com o remédio parado de novo, o reenvio não vira recusa nem reabre a dose.
	c.pararHa(t, c.remedio, 0)
	antes = c.retrato(t)
	exigirGravada(t, c.pedir(t, h, c.Cuidadoras[0], rota, corpo), 200, nova)
	c.exigirIntacto(t, antes)
	c.exigirAtivas(t)
}

// RF-61
func TestVoltarConcorrente(t *testing.T) {
	pool := testebanco.Novo(t)
	h := api(t, pool)
	t.Run("ids diferentes", func(t *testing.T) {
		c := paradoNoBanco(t, pool)
		autores, novas := [2]uuid.UUID{c.Responsavel, c.Cuidadoras[0]}, [2]uuid.UUID{uuid.New(), uuid.New()}
		var acoes [2]func()
		var respostas [2]*httptest.ResponseRecorder
		for i := range novas {
			acoes[i], respostas[i] = c.envio(t, h, autores[i], rotaDaNova(c.remedio), corpoDaDoseNova(t, novas[i], c.parada, nil))
		}
		c.disputar(t, nil, acoes[:]...)
		ganhou := 0
		if respostas[0].Code != 201 {
			ganhou = 1
		}
		exigirGravada(t, respostas[ganhou], 201, novas[ganhou])
		conferirErro(t, respostas[1-ganhou], 409, "remedio_em_uso", "")
		c.exigirVoltaComDose(t, autores[ganhou], novas[ganhou])
		if n := c.quantas(t, `SELECT count(*) FROM prescricoes WHERE id = $1`, novas[1-ganhou]); n != 0 {
			t.Error("a volta recusada gravou a prescrição")
		}
	})
	// RF-62: o segundo toque chega antes de o primeiro terminar.
	t.Run("mesmo id", func(t *testing.T) {
		c := paradoNoBanco(t, pool)
		nova := uuid.New()
		corpo := corpoDaDoseNova(t, nova, c.parada, nil)
		uma, primeira := c.envio(t, h, c.Cuidadoras[0], rotaDaNova(c.remedio), corpo)
		outra, segunda := c.envio(t, h, c.Cuidadoras[0], rotaDaNova(c.remedio), corpo)
		c.disputar(t, nil, uma, outra)
		codigos := []int{primeira.Code, segunda.Code}
		slices.Sort(codigos)
		if !slices.Equal(codigos, []int{200, 201}) {
			t.Fatalf("respostas = %v, esperado 200 e 201", codigos)
		}
		c.exigirVoltaComDose(t, c.Cuidadoras[0], nova)
	})
}

// A volta que esperou a trava usa a hora em que a obteve. Lida antes, `voltou_em` e
// `criada_em` ficariam antes de `parado_em`, porque a parada só é gravada durante a espera.
func TestVoltarRelogioDepoisDaTrava(t *testing.T) {
	c := cenarioParado{cenario: novoCenario(t), parada: uuid.New()}
	c.antiga = c.criar(t, time.Now().Add(-48*time.Hour), fixa("1", "08:00"))
	nova := uuid.New()
	acao, w := c.envio(t, api(t, c.pool), c.Cuidadoras[0], rotaDaNova(c.remedio), corpoDaDoseNova(t, nova, c.parada, nil))
	c.disputar(t, func(tx pgx.Tx) error { return c.gravarParada(t.Context(), tx, c.parada, time.Now()) }, acao)
	exigirGravada(t, w, 201, nova)
	c.exigirVoltaComDose(t, c.Cuidadoras[0], nova)
}

// RF-46 e RF-61: a volta e o desfazer disputam a mesma parada nas duas ordens de chegada.
func TestVoltarEDesfazer(t *testing.T) {
	pool := testebanco.Novo(t)
	h := api(t, pool)
	for nome, desfazerAntes := range map[string]bool{"a volta chega antes": false, "o desfazer chega antes": true} {
		t.Run(nome, func(t *testing.T) {
			c := paradoNoBanco(t, pool)
			nova := uuid.New()
			voltar, w := c.envio(t, h, c.Cuidadoras[0], rotaDaNova(c.remedio), corpoDaDoseNova(t, nova, c.parada, nil))
			var erro error
			acoes := []func(){voltar, func() { erro = c.desfazer(t.Context()) }}
			if desfazerAntes {
				slices.Reverse(acoes)
			}
			c.disputar(t, nil, acoes...)
			// A ordem da fila é do PostgreSQL. O caso confere o estado de quem ganhou.
			if w.Code == 201 {
				conferirFalha(t, erro, "remedio_em_uso")
				c.exigirVoltaComDose(t, c.Cuidadoras[0], nova)
				return
			}
			conferirErro(t, w, 409, "remedio_em_uso", "")
			if erro != nil {
				t.Fatalf("a volta foi recusada, e o desfazer também: %v", erro)
			}
			c.exigirFimDaParada(t, c.Responsavel, true)
			c.exigirAtivas(t, c.antiga)
			if n := c.prescricoes(t); n != 1 {
				t.Errorf("prescrições = %d, esperado só a de antes", n)
			}
		})
	}
	// RF-46: a tela velha, sem disputa.
	t.Run("desfazer depois da volta", func(t *testing.T) {
		c := paradoNoBanco(t, pool)
		nova := uuid.New()
		exigirGravada(t, c.pedir(t, h, c.Cuidadoras[0], rotaDaNova(c.remedio), corpoDaDoseNova(t, nova, c.parada, nil)), 201, nova)
		conferirFalha(t, c.desfazer(t.Context()), "remedio_em_uso")
		c.exigirVoltaComDose(t, c.Cuidadoras[0], nova)
	})
}

// A parada já encerrada recusa a volta, seja desfeita ou com outra dose nova. O outro remédio
// de mesmo nome prova que a parada responde antes do nome repetido.
func TestVoltarDepoisDeDesfeita(t *testing.T) {
	pool := testebanco.Novo(t)
	h := api(t, pool)
	for nome, desfeita := range map[string]bool{"desfeita": true, "com dose nova": false} {
		t.Run(nome, func(t *testing.T) {
			c := cenarioEm(t, pool)
			emVigor := c.criar(t, time.Now().Add(-48*time.Hour), fixa("1", "08:00"))
			encerrada := testebanco.Parada(t, pool, testebanco.NovaParada{
				Paciente: c.Paciente, Remedio: c.remedio, Autor: c.Responsavel,
				Em: time.Now().Add(-2 * time.Hour), VoltouEm: time.Now().Add(-time.Hour), Desfeita: desfeita,
			})
			if !desfeita {
				emVigor = c.criar(t, time.Now(), fixa("2", "08:00"))
			}
			c.outroRemedio(t)
			antes := c.retrato(t)
			w := c.pedir(t, h, c.Cuidadoras[0], rotaDaNova(c.remedio), corpoDaDoseNova(t, uuid.New(), encerrada, nil))
			conferirErro(t, w, 409, "remedio_em_uso", "")
			c.exigirIntacto(t, antes)
			c.exigirAtivas(t, emVigor)

			// De volta ao uso, a alteração comum segue sem recusa.
			trocada := uuid.New()
			w = c.pedir(t, h, c.Responsavel, rotaDaPrescricao(emVigor, "alterar"), corpoDaTroca(trocada, "Médico alterou"))
			exigirGravada(t, w, 201, trocada)
		})
	}
}

func TestVoltarParadaDeOutro(t *testing.T) {
	pool := testebanco.Novo(t)
	h := api(t, pool)
	c, alheio := paradoNoBanco(t, pool), paradoNoBanco(t, pool)
	outro := c.cenario
	outro.remedio = c.remedioChamado(t, "Outro fictício")
	doOutro := outro.criar(t, time.Now().Add(-48*time.Hour), fixa("1", "08:00"))
	paradaDoOutro := outro.pararHa(t, outro.remedio, time.Hour)
	emUso := c.remedioChamado(t, "Terceiro fictício")
	antes := c.retrato(t)

	for nome, caso := range map[string]struct{ remedio, parada uuid.UUID }{
		"parada de outro remédio parado":     {c.remedio, paradaDoOutro},
		"remédio em uso, parada de outro":    {emUso, c.parada},
		"parada de outro paciente":           {c.remedio, alheio.parada},
		"remédio e parada de outro paciente": {alheio.remedio, alheio.parada},
		"remédio de outro, parada própria":   {alheio.remedio, c.parada},
		"parada que não existe":              {c.remedio, uuid.New()},
	} {
		t.Run(nome, func(t *testing.T) {
			w := c.pedir(t, h, c.Responsavel, rotaDaNova(caso.remedio), corpoDaDoseNova(t, uuid.New(), caso.parada, nil))
			conferirErro(t, w, 404, "nao_encontrado", "")
			c.exigirIntacto(t, antes)
		})
	}
	// O remédio parado de outra família não pode se revelar pelo código da recusa.
	t.Run("remédio de outro paciente, sem parada", func(t *testing.T) {
		conferirErro(t, c.pedir(t, h, c.Responsavel, rotaDaNova(alheio.remedio), corpoDaNova(uuid.New())), 404, "nao_encontrado", "")
		c.exigirIntacto(t, antes)
	})
	// O id de outro paciente só aparece ao gravar, e a volta já escrita precisa ser desfeita.
	for nome, id := range map[string]uuid.UUID{"id de outro remédio": doOutro, "id de outro paciente": alheio.antiga} {
		t.Run(nome, func(t *testing.T) {
			w := c.pedir(t, h, c.Responsavel, rotaDaNova(c.remedio), corpoDaDoseNova(t, id, c.parada, nil))
			conferirErro(t, w, 409, "id_em_uso", "")
			c.exigirIntacto(t, antes)
			c.exigirAtivas(t)
		})
	}
}

// RF-49
func TestVoltarNomeRepetido(t *testing.T) {
	pool := testebanco.Novo(t)
	h := api(t, pool)
	t.Run("outro em uso", func(t *testing.T) {
		c := paradoNoBanco(t, pool)
		c.outroRemedio(t)
		rota, nova, antes := rotaDaNova(c.remedio), uuid.New(), c.retrato(t)
		for _, confirma := range []any{nil, false} {
			w := c.pedir(t, h, c.Cuidadoras[0], rota, corpoDaDoseNova(t, nova, c.parada, map[string]any{"confirma_nome": confirma}))
			conferirErro(t, w, 409, "nome_repetido", "")
			c.exigirIntacto(t, antes)
			c.exigirAtivas(t)
		}
		// O app repete o envio com o mesmo id e a confirmação.
		w := c.pedir(t, h, c.Cuidadoras[0], rota, corpoDaDoseNova(t, nova, c.parada, map[string]any{"confirma_nome": true}))
		exigirGravada(t, w, 201, nova)
		c.exigirVoltaComDose(t, c.Cuidadoras[0], nova)
		// O reenvio vem antes do nome repetido, mesmo sem a confirmação.
		exigirGravada(t, c.pedir(t, h, c.Cuidadoras[0], rota, corpoDaDoseNova(t, nova, c.parada, nil)), 200, nova)
	})
	t.Run("outro também parado", func(t *testing.T) {
		c := paradoNoBanco(t, pool)
		c.pararHa(t, c.outroRemedio(t), time.Hour)
		nova := uuid.New()
		w := c.pedir(t, h, c.Cuidadoras[0], rotaDaNova(c.remedio), corpoDaDoseNova(t, nova, c.parada, nil))
		exigirGravada(t, w, 201, nova)
		c.exigirVoltaComDose(t, c.Cuidadoras[0], nova)
	})
}

// RF-48
func TestParadoRecusa(t *testing.T) {
	c := novoCenario(t)
	h := api(t, c.pool)
	substituida := c.criar(t, time.Now().Add(-72*time.Hour), fixa("1", "08:00"))
	troca := uuid.New()
	rotaDaTroca, corpoRepetido := rotaDaPrescricao(substituida, "alterar"), corpoDaTroca(troca, "Médico alterou")
	exigirGravada(t, c.pedir(t, h, c.Responsavel, rotaDaTroca, corpoRepetido), 201, troca)

	// Em uso, a substituída responde `prescricao_desatualizada`. Parado, o mesmo pedido
	// responde `remedio_parado`: é o que prova a ordem das duas recusas.
	daSubstituida := map[string]string{"alterar": corpoDaTroca(uuid.New(), "Médico alterou"), "voltar": corpoDaVolta(uuid.New())}
	for acao, corpo := range daSubstituida {
		conferirErro(t, c.pedir(t, h, c.Responsavel, rotaDaPrescricao(substituida, acao), corpo), 409, "prescricao_desatualizada", "")
	}
	c.pararHa(t, c.remedio, 0)
	c.exigirAtivas(t)
	antes := c.retrato(t)

	agora := `{"id":"` + uuid.NewString() + `","motivo":"Médico alterou","comecar_agora":true,"horarios_primeiro_dia":[],
		"tipo":"fixa","quantidade":"0.5","horarios":["08:00"]}`
	nula := corpoDaDoseNova(t, uuid.New(), uuid.Nil, map[string]any{"parada": json.RawMessage("null")})
	for nome, pedido := range map[string]struct{ rota, corpo string }{
		"nova":                          {rotaDaNova(c.remedio), corpoDaNova(uuid.New())},
		"nova, com parada nula":         {rotaDaNova(c.remedio), nula},
		"alterada para amanhã":          {rotaDaPrescricao(troca, "alterar"), corpoDaTroca(uuid.New(), "Médico alterou")},
		"alterada para agora":           {rotaDaPrescricao(troca, "alterar"), agora},
		"devolvida à anterior":          {rotaDaPrescricao(troca, "voltar"), corpoDaVolta(uuid.New())},
		"substituída, alterada":         {rotaDaPrescricao(substituida, "alterar"), daSubstituida["alterar"]},
		"substituída, volta à anterior": {rotaDaPrescricao(substituida, "voltar"), daSubstituida["voltar"]},
	} {
		t.Run(nome, func(t *testing.T) {
			conferirErro(t, c.pedir(t, h, c.Responsavel, pedido.rota, pedido.corpo), 409, "remedio_parado", "")
			c.exigirIntacto(t, antes)
		})
	}
	t.Run("a troca repetida ainda volta 200", func(t *testing.T) {
		exigirGravada(t, c.pedir(t, h, c.Responsavel, rotaDaTroca, corpoRepetido), 200, troca)
		c.exigirIntacto(t, antes)
	})
}

// `parada` nula é ausente: em remédio em uso, é o cadastro comum. O outro remédio de mesmo
// nome mostra que o cadastro não ganhou a conferência da volta.
func TestParadaNulaEmUso(t *testing.T) {
	c, nova := novoCenario(t), uuid.New()
	c.outroRemedio(t)
	corpo := corpoDaDoseNova(t, nova, uuid.Nil, map[string]any{"parada": json.RawMessage("null")})
	exigirGravada(t, c.pedir(t, api(t, c.pool), c.Cuidadoras[0], rotaDaNova(c.remedio), corpo), 201, nova)
	c.exigirAtivas(t, nova)
	c.exigirAvisos(t, "remedio_voltou")
	c.exigirAvisos(t, "prescricao_alterada", c.Responsavel)
}

// RF-49: o contrato só aceita `confirma_nome` com `parada`. O campo presente é recusado com o
// remédio em uso ou parado.
func TestConfirmaNomeSemParada(t *testing.T) {
	c := paradoNoBanco(t, testebanco.Novo(t))
	h := api(t, c.pool)
	emUso := c.remedioChamado(t, "Outro fictício")
	antes := c.retrato(t)
	for nome, remedio := range map[string]uuid.UUID{"em uso": emUso, "parado": c.remedio} {
		for _, confirma := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s, %v", nome, confirma), func(t *testing.T) {
				corpo := corpoDaDoseNova(t, uuid.New(), uuid.Nil, map[string]any{"parada": nil, "confirma_nome": confirma})
				conferirErro(t, c.pedir(t, h, c.Cuidadoras[0], rotaDaNova(remedio), corpo), 422, "entrada_invalida", "confirma_nome")
				c.exigirIntacto(t, antes)
			})
		}
	}
}

// A tela velha não troca a prescrição que a parada encerrou, ou o remédio de volta teria duas
// doses ativas. Desfeita a parada, a mesma prescrição aceita a troca.
func TestAlterarEncerradaPelaParada(t *testing.T) {
	pool := testebanco.Novo(t)
	h := api(t, pool)
	preparar := func(t *testing.T) (c cenarioParado, substituida uuid.UUID) {
		c = cenarioParado{cenario: cenarioEm(t, pool)}
		// A anterior dá à rota de voltar para onde ir.
		substituida = c.criar(t, time.Now().Add(-48*time.Hour), fixa("1", "08:00"))
		c.antiga = c.trocar(t, time.Now(), substituida, comecaAgora(fixa("2", "08:00")))
		return c, substituida
	}
	for acao, corpoDe := range map[string]func() string{
		"alterar": func() string { return corpoDaTroca(uuid.New(), "Médico alterou") },
		"voltar":  func() string { return corpoDaVolta(uuid.New()) },
	} {
		t.Run(acao+" depois da volta com dose nova", func(t *testing.T) {
			c, _ := preparar(t)
			c.parada = c.pararHa(t, c.remedio, 0)
			nova := uuid.New()
			w := c.pedir(t, h, c.Responsavel, rotaDaNova(c.remedio), corpoDaDoseNova(t, nova, c.parada, nil))
			exigirGravada(t, w, 201, nova)
			antes := c.retrato(t)
			conferirErro(t, c.pedir(t, h, c.Responsavel, rotaDaPrescricao(c.antiga, acao), corpoDe()), 409, "prescricao_desatualizada", "")
			c.exigirIntacto(t, antes)
			c.exigirAtivas(t, nova)
		})
		// A parada e a volta terminam enquanto o pedido espera: só a releitura as vê.
		t.Run(acao+" esperando a trava", func(t *testing.T) {
			c, _ := preparar(t)
			c.parada = uuid.New()
			pedido, w := c.envio(t, h, c.Responsavel, rotaDaPrescricao(c.antiga, acao), corpoDe())
			c.disputar(t, func(tx pgx.Tx) error {
				quando := time.Now()
				if err := c.gravarParada(t.Context(), tx, c.parada, quando); err != nil {
					return err
				}
				_, err := repository.New(tx).ParadaVoltar(t.Context(), repository.ParadaVoltarParams{
					PacienteID: c.Paciente, RemedioID: c.remedio, ID: c.parada, AutorID: c.Responsavel, Agora: quando.Add(time.Millisecond),
				})
				return err
			}, pedido)
			conferirErro(t, w, 409, "prescricao_desatualizada", "")
			c.exigirAtivas(t)
			if n := c.prescricoes(t); n != 2 {
				t.Errorf("prescrições = %d, esperado 2", n)
			}
		})
		t.Run(acao+" a reaberta pelo desfazer", func(t *testing.T) {
			c, substituida := preparar(t)
			c.parada = c.pararHa(t, c.remedio, 0)
			if err := c.desfazer(t.Context()); err != nil {
				t.Fatal(err)
			}
			c.exigirAtivas(t, c.antiga)
			w := c.pedir(t, h, c.Responsavel, rotaDaPrescricao(c.antiga, acao), corpoDe())
			if w.Code != 201 {
				t.Fatalf("resposta = %d %s, esperado 201", w.Code, codigoDe(w))
			}
			if n := c.quantas(t, `SELECT count(*) FROM prescricoes WHERE remedio_id = $1 AND substituida_por IS NULL
				AND encerrada_em IS NULL AND id NOT IN ($2, $3)`, c.remedio, c.antiga, substituida); n != 1 {
				t.Errorf("prescrições novas em vigor = %d, esperado 1", n)
			}
			if n := c.quantas(t, `SELECT count(*) FROM prescricoes WHERE id = $1 AND substituida_por IS NOT NULL`, c.antiga); n != 1 {
				t.Error("a reaberta não foi substituída")
			}
		})
	}
}

// RF-63: a prescrição e a parada disputam a trava nas duas ordens de chegada.
func TestPrescreverEParar(t *testing.T) {
	pool := testebanco.Novo(t)
	h := api(t, pool)
	for _, caso := range []struct {
		nome                 string
		alterar, paradaAntes bool
	}{
		{"nova antes da parada", false, false},
		{"nova depois da parada", false, true},
		{"alterada antes da parada", true, false},
		{"alterada depois da parada", true, true},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			c := cenarioEm(t, pool)
			antiga := c.criar(t, time.Now().Add(-48*time.Hour), fixa("1", "08:00"))
			id, nova := uuid.New(), uuid.New()
			rota, corpo := rotaDaNova(c.remedio), corpoDaNova(nova)
			if caso.alterar {
				rota, corpo = rotaDaPrescricao(antiga, "alterar"), corpoDaTroca(nova, "Médico alterou")
			}
			prescrever, w := c.envio(t, h, c.Cuidadoras[0], rota, corpo)
			var erro error
			acoes := []func(){prescrever, func() {
				erro = banco.EmTransacao(t.Context(), pool, func(tx pgx.Tx) error {
					if _, err := estoque.Travar(t.Context(), tx, c.Paciente, c.remedio); err != nil {
						return err
					}
					return c.gravarParada(t.Context(), tx, id, time.Now())
				})
			}}
			if caso.paradaAntes {
				slices.Reverse(acoes)
			}
			c.disputar(t, nil, acoes...)
			if erro != nil {
				t.Fatal(erro)
			}
			gravadas := 1
			if !caso.paradaAntes {
				if w.Code != 201 {
					t.Fatalf("resposta = %d %s, esperado 201", w.Code, codigoDe(w))
				}
				gravadas = 2
				if n := c.quantas(t, `SELECT count(*) FROM prescricoes WHERE id = $1 AND encerrada_em IS NOT NULL AND parada_id = $2`, nova, id); n != 1 {
					t.Error("a prescrição gravada antes não foi encerrada pela parada")
				}
			} else {
				conferirErro(t, w, 409, "remedio_parado", "")
			}
			c.exigirAtivas(t)
			if n := c.prescricoes(t); n != gravadas {
				t.Errorf("prescrições = %d, esperado %d", n, gravadas)
			}
			if n := c.quantas(t, `SELECT count(*) FROM paradas WHERE remedio_id = $1 AND voltou_em IS NULL`, c.remedio); n != 1 {
				t.Errorf("paradas abertas = %d, esperado 1", n)
			}
		})
	}
}

// RF-53: a volta da cuidadora não gera o aviso comum, e o cadastro dela em remédio em uso
// continua gerando.
func TestVoltarNaoAvisaAlteracao(t *testing.T) {
	pool := testebanco.Novo(t)
	h := api(t, pool)
	c, nova := paradoNoBanco(t, pool), uuid.New()
	w := c.pedir(t, h, c.Cuidadoras[0], rotaDaNova(c.remedio), corpoDaDoseNova(t, nova, c.parada, nil))
	exigirGravada(t, w, 201, nova)
	c.exigirAvisos(t, "prescricao_alterada")
	c.exigirAvisos(t, "remedio_voltou", c.equipeMenos(c.Cuidadoras[0])...)

	comum, cadastro := cenarioEm(t, pool), uuid.New()
	w = comum.pedir(t, h, comum.Cuidadoras[0], rotaDaNova(comum.remedio), corpoDaNova(cadastro))
	exigirGravada(t, w, 201, cadastro)
	comum.exigirAvisos(t, "prescricao_alterada", comum.Responsavel)
	comum.exigirAvisos(t, "remedio_voltou")
}

// RF-47 com RF-09: a compra é avaliada com a dose nova já gravada. Avaliada antes, o remédio
// ainda não teria consumo, e nenhuma reposição nasceria.
func TestVoltarAvaliaReposicao(t *testing.T) {
	pool := testebanco.Novo(t)
	h := api(t, pool)
	for nome, caso := range map[string]struct {
		quantidade string
		abertas    int
	}{
		"saldo baixo para a dose nova": {"5", 1}, // 40 comprimidos, 10 por dia, prazo de 10 dias
		"saldo que ainda dura":         {"1", 0}, // 2 por dia
	} {
		t.Run(nome, func(t *testing.T) {
			c := cenarioParado{cenario: cenarioEm(t, pool)}
			if _, err := pool.Exec(t.Context(), `INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, autor_id)
				VALUES (gen_random_uuid(), $1, $2, 40, 'contagem', now() - interval '3 days', $3)`, c.Paciente, c.remedio, c.Responsavel); err != nil {
				t.Fatal(err)
			}
			c.antiga = c.criar(t, time.Now().Add(-48*time.Hour), fixa("1", "08:00"))
			c.parada = c.pararHa(t, c.remedio, time.Hour)
			dispensada := uuid.New()
			if _, err := pool.Exec(t.Context(), `INSERT INTO reposicoes (id, paciente_id, remedio_id, situacao, responsavel_id)
				VALUES ($1, $2, $3, 'dispensada', $4)`, dispensada, c.Paciente, c.remedio, c.Cuidadoras[1]); err != nil {
				t.Fatal(err)
			}
			nova := uuid.New()
			w := c.pedir(t, h, c.Cuidadoras[0], rotaDaNova(c.remedio), corpoDaDoseNova(t, nova, c.parada, map[string]any{"quantidade": caso.quantidade}))
			exigirGravada(t, w, 201, nova)

			if n := c.quantas(t, `SELECT count(*) FROM reposicoes WHERE id = $1 AND situacao = 'dispensada' AND responsavel_id = $2`,
				dispensada, c.Cuidadoras[1]); n != 1 {
				t.Error("a reposição dispensada foi alterada")
			}
			if n := c.quantas(t, `SELECT count(*) FROM reposicoes WHERE remedio_id = $1 AND id <> $2 AND situacao = 'aberta' AND responsavel_id IS NULL`,
				c.remedio, dispensada); n != caso.abertas {
				t.Errorf("reposições novas, sem dono = %d, esperado %d", n, caso.abertas)
			}
			if n := c.quantas(t, `SELECT count(*) FROM reposicoes WHERE remedio_id = $1`, c.remedio); n != 1+caso.abertas {
				t.Errorf("reposições = %d, esperado %d", n, 1+caso.abertas)
			}
			avisados := []uuid.UUID{}
			if caso.abertas == 1 {
				avisados = c.equipeMenos(uuid.Nil)
			}
			c.exigirAvisos(t, "reposicao_aberta", avisados...)
		})
	}
}
