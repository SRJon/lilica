package parada

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

// paradoEm é 10h de 2026-03-02 em São Paulo.
var paradoEm = time.Date(2026, time.March, 2, 13, 0, 0, 0, time.UTC)

const nomeFicticio = "Remédio fictício"

// cenario é uma família com um remédio de duas doses por dia.
type cenario struct {
	testebanco.FamiliaFicticia
	pool                *pgxpool.Pool
	remedio, prescricao uuid.UUID
}

func novoCenario(t *testing.T) cenario {
	t.Helper()
	return cenarioEm(t, testebanco.Novo(t))
}

func cenarioEm(t *testing.T, pool *pgxpool.Pool) cenario {
	t.Helper()
	c := cenario{FamiliaFicticia: testebanco.Familia(t, pool), pool: pool}
	c.remedio = c.novoRemedio(t, nomeFicticio)
	c.prescricao = c.prescrever(t, nil)
	return c
}

func (c cenario) executar(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := c.pool.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func (c cenario) novoRemedio(t *testing.T, nome string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, $3, 'comprimido', 'oral', 30, false, 10)`, id, c.Paciente, nome)
	return id
}

// prescrever grava uma prescrição de 8h e 20h. A encerrada é a que uma troca parou.
func (c cenario) prescrever(t *testing.T, encerradaEm *time.Time) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, encerrada_em, autor_id)
		VALUES ($1, $2, $3, gen_random_uuid(), 'fixa', 1, '{08:00,20:00}', '2026-02-01', $4, $5)`,
		id, c.Paciente, c.remedio, encerradaEm, c.Responsavel)
	return id
}

func (c cenario) parar(t *testing.T) uuid.UUID {
	t.Helper()
	return c.pararRemedio(t, c.remedio)
}

func (c cenario) pararRemedio(t *testing.T, remedio uuid.UUID) uuid.UUID {
	t.Helper()
	return testebanco.Parada(t, c.pool, testebanco.NovaParada{
		Paciente: c.Paciente, Remedio: remedio, Autor: c.Responsavel, Em: paradoEm,
	})
}

func (c cenario) responsavel() acesso.Membro { return c.membro(c.Responsavel, "responsavel") }

func (c cenario) cuidadora() acesso.Membro { return c.membro(c.Cuidadoras[0], "cuidadora") }

func (c cenario) membro(usuario uuid.UUID, papel string) acesso.Membro {
	return acesso.Membro{Usuario: usuario, Paciente: c.Paciente, Papel: papel, Fuso: time.UTC}
}

func (c cenario) desfazer(ctx context.Context, m acesso.Membro, remedio, id uuid.UUID, confirma bool, quando time.Time) error {
	return banco.EmTransacao(ctx, c.pool, func(tx pgx.Tx) error {
		return Desfazer(ctx, tx, m, remedio, id, confirma, func() time.Time { return quando })
	})
}

func (c cenario) desfazerOK(t *testing.T, id uuid.UUID, quando time.Time) {
	t.Helper()
	if err := c.desfazer(t.Context(), c.cuidadora(), c.remedio, id, false, quando); err != nil {
		t.Fatal(err)
	}
}

// voltar faz o que a rota da dose nova faz com a parada, sem gravar a dose.
func (c cenario) voltar(ctx context.Context, m acesso.Membro, remedio, id uuid.UUID, confirma bool, quando time.Time) error {
	return banco.EmTransacao(ctx, c.pool, func(tx pgx.Tx) error {
		p, err := ParaVoltar(ctx, tx, m, remedio, id)
		if err != nil {
			return err
		}
		return Voltar(ctx, tx, m, Volta{Parada: p, ConfirmaNome: confirma, Agora: quando})
	})
}

func (c cenario) contar(t *testing.T, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := c.pool.QueryRow(t.Context(), sql, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// retrato junta tudo o que uma volta altera, para provar que nada mudou.
func (c cenario) retrato(t *testing.T) string {
	t.Helper()
	var s string
	err := c.pool.QueryRow(t.Context(), `SELECT concat_ws(E'\n',
		(SELECT json_agg(x ORDER BY id) FROM paradas x), (SELECT json_agg(x ORDER BY id) FROM prescricoes x),
		(SELECT json_agg(x ORDER BY id) FROM alteracoes x), (SELECT json_agg(x ORDER BY id) FROM notificacoes x),
		(SELECT json_agg(x ORDER BY id) FROM reposicoes x))`).Scan(&s)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// emVigor lista as prescrições do remédio que não estão encerradas.
func (c cenario) emVigor(t *testing.T) []uuid.UUID {
	t.Helper()
	linhas, err := c.pool.Query(t.Context(), `SELECT id FROM prescricoes
		WHERE remedio_id = $1 AND encerrada_em IS NULL AND parada_id IS NULL`, c.remedio)
	if err != nil {
		t.Fatal(err)
	}
	ids, err := pgx.CollectRows(linhas, pgx.RowTo[uuid.UUID])
	if err != nil {
		t.Fatal(err)
	}
	return ids
}

// conferirRecusa passa o erro pela resposta da API e confere que nada foi gravado.
func (c cenario) conferirRecusa(t *testing.T, antes string, err error, status int, codigo string) {
	t.Helper()
	if err == nil {
		t.Fatalf("gravou, esperado %d %s", status, codigo)
	}
	w := httptest.NewRecorder()
	web.Adaptar(func(http.ResponseWriter, *http.Request) error { return err }).
		ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/", nil))
	var corpo struct{ Codigo, Detalhe string }
	_ = json.Unmarshal(w.Body.Bytes(), &corpo)
	if w.Code != status || corpo.Codigo != codigo || corpo.Detalhe != "" {
		t.Fatalf("resposta = %d %+v (%v), esperado %d %s", w.Code, corpo, err, status, codigo)
	}
	if depois := c.retrato(t); depois != antes {
		t.Errorf("a recusa alterou o banco:\n%s\nantes:\n%s", depois, antes)
	}
}

// RF-44
func TestDesfazerReabre(t *testing.T) {
	c := novoCenario(t)
	trocadaEm := paradoEm.Add(-time.Hour)
	trocada := c.prescrever(t, &trocadaEm)
	horarios := `SELECT count(*) FROM prescricoes WHERE id = $1 AND horarios = '{08:00,20:00}' AND quantidade = 1`
	parada := c.parar(t)
	if ids := c.emVigor(t); len(ids) != 0 {
		t.Fatalf("em vigor com o remédio parado = %v", ids)
	}
	volta := paradoEm.Add(time.Hour)
	c.desfazerOK(t, parada, volta)

	if ids := c.emVigor(t); !slices.Equal(ids, []uuid.UUID{c.prescricao}) {
		t.Errorf("em vigor = %v, esperado só %v", ids, c.prescricao)
	}
	if c.contar(t, horarios, c.prescricao) != 1 {
		t.Error("a dose ou os horários mudaram")
	}
	if c.contar(t, `SELECT count(*) FROM prescricoes WHERE id = $1 AND encerrada_em = $2`, trocada, trocadaEm) != 1 {
		t.Error("a trocada antes da parada foi alterada")
	}
	if c.contar(t, `SELECT count(*) FROM paradas WHERE id = $1 AND desfeita AND voltou_em = $2 AND voltou_por = $3`,
		parada, volta, c.Cuidadoras[0]) != 1 {
		t.Error("a parada não guardou a volta, com autora e hora")
	}
}

// RF-44
func TestDesfazerNoPrazo(t *testing.T) {
	pool := testebanco.Novo(t)
	t.Run("24 horas exatas", func(t *testing.T) {
		c := cenarioEm(t, pool)
		c.desfazerOK(t, c.parar(t), paradoEm.Add(24*time.Hour))
		if ids := c.emVigor(t); len(ids) != 1 {
			t.Errorf("em vigor = %v, esperado uma", ids)
		}
	})
	t.Run("um segundo depois", func(t *testing.T) {
		c := cenarioEm(t, pool)
		parada := c.parar(t)
		antes := c.retrato(t)
		err := c.desfazer(t.Context(), c.responsavel(), c.remedio, parada, false, paradoEm.Add(24*time.Hour+time.Second))
		c.conferirRecusa(t, antes, err, http.StatusConflict, "prazo_encerrado")
	})
}

// O pedido que esperou a trava decide o prazo com a hora em que a obteve.
func TestDesfazerLeRelogioDepoisDaTrava(t *testing.T) {
	c := novoCenario(t)
	parada := c.parar(t)
	lido := false
	err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) error {
		return Desfazer(t.Context(), tx, c.responsavel(), c.remedio, parada, false, func() time.Time {
			lido = true
			// Outra conexão só trava a linha se o Desfazer ainda não a travou.
			_, err := c.pool.Exec(t.Context(), `SELECT 1 FROM remedios WHERE id = $1 FOR UPDATE NOWAIT`, c.remedio)
			if err == nil {
				t.Error("o relógio foi lido antes da trava")
			}
			return paradoEm.Add(time.Hour)
		})
	})
	if err != nil || !lido {
		t.Fatalf("erro = %v, relógio lido = %v", err, lido)
	}
}

// RF-51: vale também depois do prazo, porque o envio repetido vem antes das outras regras.
func TestDesfazerRepetido(t *testing.T) {
	c := novoCenario(t)
	parada := c.parar(t)
	c.desfazerOK(t, parada, paradoEm.Add(time.Hour))
	antes := c.retrato(t)
	for _, quando := range []time.Duration{time.Hour + time.Minute, 48 * time.Hour} {
		c.desfazerOK(t, parada, paradoEm.Add(quando))
		if depois := c.retrato(t); depois != antes {
			t.Fatalf("a repetição em %s alterou o banco:\n%s\nantes:\n%s", quando, depois, antes)
		}
	}
}

// RF-46: a dose nova responde antes do prazo, que também já passou no segundo caso.
func TestDesfazerDepoisDaVolta(t *testing.T) {
	c := novoCenario(t)
	parada := c.parar(t)
	if err := c.voltar(t.Context(), c.responsavel(), c.remedio, parada, false, paradoEm.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	nova := c.prescrever(t, nil)
	antes := c.retrato(t)
	for _, quando := range []time.Duration{2 * time.Hour, 48 * time.Hour} {
		err := c.desfazer(t.Context(), c.cuidadora(), c.remedio, parada, false, paradoEm.Add(quando))
		c.conferirRecusa(t, antes, err, http.StatusConflict, "remedio_em_uso")
	}
	if ids := c.emVigor(t); !slices.Equal(ids, []uuid.UUID{nova}) {
		t.Errorf("em vigor = %v, esperado só a dose nova", ids)
	}
}

// A parada encerrada não volta de novo, seja desfeita ou com dose nova. Voltar confere outra
// vez, porque quem chama pode ter lido a parada antes.
func TestVoltarParadaEncerrada(t *testing.T) {
	pool := testebanco.Novo(t)
	for nome, desfeita := range map[string]bool{"desfeita": true, "com dose nova": false} {
		t.Run(nome, func(t *testing.T) {
			c := cenarioEm(t, pool)
			id := c.parar(t)
			var velha repository.Parada
			err := banco.EmTransacao(t.Context(), pool, func(tx pgx.Tx) (err error) {
				if velha, err = ParaVoltar(t.Context(), tx, c.responsavel(), c.remedio, id); err != nil {
					return err
				}
				return Voltar(t.Context(), tx, c.responsavel(), Volta{Parada: velha, Desfeita: desfeita, Agora: paradoEm.Add(time.Hour)})
			})
			if err != nil {
				t.Fatal(err)
			}
			// Com o nome repetido, a resposta ainda é a da parada encerrada: ela vem antes.
			c.novoRemedio(t, nomeFicticio)
			antes, depois := c.retrato(t), paradoEm.Add(2*time.Hour)
			err = c.voltar(t.Context(), c.responsavel(), c.remedio, id, false, depois)
			c.conferirRecusa(t, antes, err, http.StatusConflict, "remedio_em_uso")
			err = banco.EmTransacao(t.Context(), pool, func(tx pgx.Tx) error {
				return Voltar(t.Context(), tx, c.responsavel(), Volta{Parada: velha, ConfirmaNome: true, Agora: depois})
			})
			c.conferirRecusa(t, antes, err, http.StatusConflict, "remedio_em_uso")
		})
	}
}

func TestParadaDeOutro(t *testing.T) {
	pool := testebanco.Novo(t)
	c, alheio := cenarioEm(t, pool), cenarioEm(t, pool)
	parada, daOutraFamilia := c.parar(t), alheio.parar(t)
	outro := c.novoRemedio(t, "Outro fictício")
	antes := c.retrato(t)
	for nome, caso := range map[string]struct{ remedio, parada uuid.UUID }{
		"outro remédio":                         {outro, parada},
		"outro paciente":                        {c.remedio, daOutraFamilia},
		"remédio e parada de outro paciente":    {alheio.remedio, daOutraFamilia},
		"id que não existe":                     {c.remedio, uuid.New()},
		"parada própria, remédio de outro lado": {alheio.remedio, parada},
	} {
		t.Run(nome, func(t *testing.T) {
			quando := paradoEm.Add(time.Hour)
			err := c.desfazer(t.Context(), c.responsavel(), caso.remedio, caso.parada, false, quando)
			c.conferirRecusa(t, antes, err, http.StatusNotFound, "nao_encontrado")
			err = c.voltar(t.Context(), c.responsavel(), caso.remedio, caso.parada, false, quando)
			c.conferirRecusa(t, antes, err, http.StatusNotFound, "nao_encontrado")
		})
	}
}

func TestAberta(t *testing.T) {
	pool := testebanco.Novo(t)
	c, alheio := cenarioEm(t, pool), cenarioEm(t, pool)
	aberta := func(paciente, remedio uuid.UUID) (p *repository.ParadaAbertaRow) {
		t.Helper()
		err := banco.EmTransacao(t.Context(), pool, func(tx pgx.Tx) (err error) {
			p, err = Aberta(t.Context(), tx, paciente, remedio)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	if p := aberta(c.Paciente, c.remedio); p != nil {
		t.Errorf("sem parada = %+v, esperado nulo", p)
	}
	id := c.parar(t)
	if p := aberta(c.Paciente, c.remedio); p == nil || p.Parada.ID != id || p.AutorNome != "Responsável Fictício" {
		t.Errorf("parado = %+v", p)
	}
	if p := aberta(alheio.Paciente, c.remedio); p != nil {
		t.Errorf("de outro paciente = %+v, esperado nulo", p)
	}
	c.desfazerOK(t, id, paradoEm.Add(time.Hour))
	if p := aberta(c.Paciente, c.remedio); p != nil {
		t.Errorf("desfeita = %+v, esperado nulo", p)
	}
}

// RF-49: vale para o desfazer e para a dose nova.
func TestNomeRepetido(t *testing.T) {
	pool := testebanco.Novo(t)
	type acao func(cenario, uuid.UUID, bool) error
	for nome, voltar := range map[string]acao{
		"desfazer": func(c cenario, id uuid.UUID, confirma bool) error {
			return c.desfazer(t.Context(), c.cuidadora(), c.remedio, id, confirma, paradoEm.Add(time.Hour))
		},
		"dose nova": func(c cenario, id uuid.UUID, confirma bool) error {
			return c.voltar(t.Context(), c.cuidadora(), c.remedio, id, confirma, paradoEm.Add(time.Hour))
		},
	} {
		t.Run(nome+" com outro em uso", func(t *testing.T) {
			c := cenarioEm(t, pool)
			parada := c.parar(t)
			c.novoRemedio(t, nomeFicticio)
			antes := c.retrato(t)
			c.conferirRecusa(t, antes, voltar(c, parada, false), http.StatusConflict, "nome_repetido")
			if err := voltar(c, parada, true); err != nil {
				t.Errorf("com a confirmação = %v, esperado gravar", err)
			}
		})
		t.Run(nome+" com outro parado", func(t *testing.T) {
			c := cenarioEm(t, pool)
			parada := c.parar(t)
			c.pararRemedio(t, c.novoRemedio(t, nomeFicticio))
			if err := voltar(c, parada, false); err != nil {
				t.Errorf("erro = %v, esperado gravar", err)
			}
		})
	}
	t.Run("o prazo vem antes do nome", func(t *testing.T) {
		c := cenarioEm(t, pool)
		parada := c.parar(t)
		c.novoRemedio(t, nomeFicticio)
		antes := c.retrato(t)
		err := c.desfazer(t.Context(), c.cuidadora(), c.remedio, parada, false, paradoEm.Add(25*time.Hour))
		c.conferirRecusa(t, antes, err, http.StatusConflict, "prazo_encerrado")
	})
}

// RF-52
func TestVoltaNoHistorico(t *testing.T) {
	pool := testebanco.Novo(t)
	for nome, voltar := range map[string]func(cenario, uuid.UUID) error{
		"desfazer": func(c cenario, id uuid.UUID) error {
			return c.desfazer(t.Context(), c.cuidadora(), c.remedio, id, false, paradoEm.Add(time.Hour))
		},
		"dose nova": func(c cenario, id uuid.UUID) error {
			return c.voltar(t.Context(), c.cuidadora(), c.remedio, id, false, paradoEm.Add(time.Hour))
		},
	} {
		t.Run(nome, func(t *testing.T) {
			c := cenarioEm(t, pool)
			if err := voltar(c, c.parar(t)); err != nil {
				t.Fatal(err)
			}
			var (
				autor, item  uuid.UUID
				motivo, tipo string
				antigo, novo map[string]*string
			)
			// Scan falha com nenhuma linha, e a contagem recusa a segunda.
			err := pool.QueryRow(t.Context(), `SELECT autor_id, item_id, motivo, item_tipo, valor_antigo, valor_novo
				FROM alteracoes WHERE remedio_id = $1`, c.remedio).Scan(&autor, &item, &motivo, &tipo, &antigo, &novo)
			if err != nil {
				t.Fatal(err)
			}
			if n := c.contar(t, `SELECT count(*) FROM alteracoes WHERE remedio_id = $1`, c.remedio); n != 1 {
				t.Errorf("linhas no histórico = %d, esperado 1", n)
			}
			if autor != c.Cuidadoras[0] || item != c.remedio || motivo != "voltou a ser usado" || tipo != "remedio" {
				t.Errorf("histórico = autor %v, item %v, motivo %q, tipo %q", autor, item, motivo, tipo)
			}
			if v := antigo["parado_em"]; len(antigo) != 1 || v == nil || *v != "2026-03-02T13:00:00Z" {
				t.Errorf("valor antigo = %v", antigo)
			}
			if v, tem := novo["parado_em"]; len(novo) != 1 || !tem || v != nil {
				t.Errorf("valor novo = %v, esperado parado_em presente e nulo", novo)
			}
		})
	}
}

// RF-53
func TestVoltaAvisaTodos(t *testing.T) {
	pool := testebanco.Novo(t)
	for nome, desfaz := range map[string]bool{"desfazer": true, "dose nova": false} {
		t.Run(nome, func(t *testing.T) {
			c := cenarioEm(t, pool)
			// A removida já não é da equipe, e não recebe.
			c.executar(t, `UPDATE membros SET situacao = 'removido' WHERE usuario_id = $1`, c.Cuidadoras[2])
			parada, quando := c.parar(t), paradoEm.Add(time.Hour)
			err := error(nil)
			if desfaz {
				err = c.desfazer(t.Context(), c.cuidadora(), c.remedio, parada, false, quando)
			} else {
				err = c.voltar(t.Context(), c.cuidadora(), c.remedio, parada, false, quando)
			}
			if err != nil {
				t.Fatal(err)
			}
			for pessoa, esperado := range map[uuid.UUID]int{
				c.Responsavel: 1, c.Cuidadoras[0]: 0, c.Cuidadoras[1]: 1, c.Cuidadoras[2]: 0,
			} {
				// O assunto é o fim da chave: o id da parada, sem nome de ninguém.
				n := c.contar(t, `SELECT count(*) FROM notificacoes WHERE paciente_id = $1 AND destinatario_id = $2
					AND tipo = 'remedio_voltou' AND chave LIKE '%:' || $3::text`, c.Paciente, pessoa, parada.String())
				if n != esperado {
					t.Errorf("avisos de volta a %v = %d, esperado %d", pessoa, n, esperado)
				}
			}
			if n := c.contar(t, `SELECT count(*) FROM notificacoes WHERE paciente_id = $1 AND tipo = 'prescricao_alterada'`, c.Paciente); n != 0 {
				t.Errorf("prescricao_alterada = %d, esperado 0", n)
			}
		})
	}
}

// Sem saldo, o remédio de volta já pede compra. Quem assumiu a antiga não assume a nova.
func TestDesfazerAvaliaReposicao(t *testing.T) {
	c := novoCenario(t)
	dispensada := uuid.New()
	c.executar(t, `INSERT INTO reposicoes (id, paciente_id, remedio_id, situacao, responsavel_id) VALUES ($1, $2, $3, 'dispensada', $4)`,
		dispensada, c.Paciente, c.remedio, c.Cuidadoras[1])
	c.desfazerOK(t, c.parar(t), paradoEm.Add(time.Hour))
	if n := c.contar(t, `SELECT count(*) FROM reposicoes WHERE id = $1 AND situacao = 'dispensada' AND responsavel_id = $2`,
		dispensada, c.Cuidadoras[1]); n != 1 {
		t.Error("a dispensada foi alterada")
	}
	if n := c.contar(t, `SELECT count(*) FROM reposicoes WHERE remedio_id = $1 AND id <> $2 AND situacao = 'aberta' AND responsavel_id IS NULL`,
		c.remedio, dispensada); n != 1 {
		t.Errorf("reposições novas sem dono = %d, esperado 1", n)
	}
}

// RF-51
func TestDesfazerConcorrente(t *testing.T) {
	c := novoCenario(t)
	parada := c.parar(t)
	dona, err := c.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = dona.Rollback(context.Background()) }()
	if _, err := dona.Exec(t.Context(), `SELECT 1 FROM remedios WHERE id = $1 FOR UPDATE`, c.remedio); err != nil {
		t.Fatal(err)
	}
	var erros [2]error
	var espera sync.WaitGroup
	for i, m := range []acesso.Membro{c.responsavel(), c.cuidadora()} {
		espera.Go(func() {
			erros[i] = c.desfazer(t.Context(), m, c.remedio, parada, false, paradoEm.Add(time.Hour))
		})
	}
	// Os dois já chegaram quando a trava sai, então nenhum roda depois do outro por acaso.
	c.esperarTravas(t, 2)
	if err := dona.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	espera.Wait()
	if erros[0] != nil || erros[1] != nil {
		t.Errorf("erros = %v, esperado nenhum", erros)
	}
	if n := c.contar(t, `SELECT count(*) FROM alteracoes WHERE remedio_id = $1`, c.remedio); n != 1 {
		t.Errorf("linhas no histórico = %d, esperado 1", n)
	}
	if n := c.contar(t, `SELECT count(*) FROM notificacoes WHERE tipo = 'remedio_voltou'`); n != 3 {
		t.Errorf("avisos de volta = %d, esperado 3", n)
	}
}

// esperarTravas volta quando n conexões deste banco esperam uma trava.
func (c cenario) esperarTravas(t *testing.T, n int) {
	t.Helper()
	for limite := time.Now().Add(10 * time.Second); time.Now().Before(limite); time.Sleep(10 * time.Millisecond) {
		if c.contar(t, `SELECT count(*) FROM pg_stat_activity
			WHERE datname = current_database() AND wait_event_type = 'Lock'`) >= n {
			return
		}
	}
	t.Fatalf("menos de %d conexões esperaram a trava", n)
}
