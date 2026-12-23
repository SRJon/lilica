package plantao

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

var ctx = context.Background()

// ambiente é a API de plantão atrás do Autenticar e do Proteger de verdade.
type ambiente struct {
	t       *testing.T
	pool    *pgxpool.Pool
	api     http.Handler
	familia testebanco.FamiliaFicticia
}

func novoAmbiente(t *testing.T) *ambiente {
	t.Helper()
	pool := testebanco.Novo(t)
	servico := conta.Novo(pool, config.Config{URLPublica: "https://lilica.example"})
	mux := http.NewServeMux()
	for _, rota := range Rotas(pool) {
		mux.Handle(rota.Metodo+" "+rota.Padrao, servico.Autenticar(acesso.Proteger(pool, rota)))
	}
	return &ambiente{t: t, pool: pool, familia: testebanco.Familia(t, pool),
		api: web.Registrar(slog.New(slog.DiscardHandler), mux)}
}

func (a *ambiente) executar(sql string, args ...any) {
	a.t.Helper()
	if _, err := a.pool.Exec(ctx, sql, args...); err != nil {
		a.t.Fatal(err)
	}
}

func (a *ambiente) contar(sql string, args ...any) int {
	a.t.Helper()
	var n int
	if err := a.pool.QueryRow(ctx, sql, args...).Scan(&n); err != nil {
		a.t.Fatal(err)
	}
	return n
}

// pedido prepara a chamada já com sessão, para o envio poder sair de goroutine.
func (a *ambiente) pedido(usuario uuid.UUID, metodo, sufixo string) *http.Request {
	a.t.Helper()
	token := uuid.NewString()
	a.executar(`INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	r := httptest.NewRequest(metodo, "/api/pacientes/"+a.familia.Paciente.String()+"/plantao"+sufixo, nil)
	r.Header.Set("Authorization", "Bearer "+token)
	return r
}

func (a *ambiente) enviar(r *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	a.api.ServeHTTP(w, r)
	return w
}

func (a *ambiente) consultar(usuario uuid.UUID) *Plantao {
	a.t.Helper()
	w := a.enviar(a.pedido(usuario, "GET", ""))
	if w.Code != http.StatusOK {
		a.t.Fatalf("GET = %d %s", w.Code, w.Body)
	}
	return ler[*Plantao](a.t, w)
}

// respostaAssumir lê os registros como mapa para conferir o contrato campo a campo.
type respostaAssumir struct {
	Plantao       Plantao `json:"plantao"`
	TurnoAnterior *struct {
		Plantao   Plantao          `json:"plantao"`
		Registros []map[string]any `json:"registros"`
	} `json:"turno_anterior"`
}

func (a *ambiente) assumir(usuario uuid.UUID, status int) respostaAssumir {
	a.t.Helper()
	w := a.enviar(a.pedido(usuario, "POST", "/assumir"))
	if w.Code != status {
		a.t.Fatalf("assumir = %d %s, esperado %d", w.Code, w.Body, status)
	}
	return ler[respostaAssumir](a.t, w)
}

func ler[T any](t *testing.T, w *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatalf("%v em %s", err, w.Body)
	}
	return v
}

// abrir grava um plantão aberto que começou em `inicio`.
func (a *ambiente) abrir(paciente, cuidadora uuid.UUID, inicio time.Time) uuid.UUID {
	a.t.Helper()
	var id uuid.UUID
	err := a.pool.QueryRow(ctx, `INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, $3) RETURNING id`,
		paciente, cuidadora, inicio).Scan(&id)
	if err != nil {
		a.t.Fatal(err)
	}
	return id
}

func (a *ambiente) fim(id uuid.UUID) *time.Time {
	a.t.Helper()
	var fim *time.Time
	if err := a.pool.QueryRow(ctx, `SELECT fim FROM plantoes WHERE id = $1`, id).Scan(&fim); err != nil {
		a.t.Fatal(err)
	}
	return fim
}

func (a *ambiente) terminouEm(id uuid.UUID, esperado time.Time) {
	a.t.Helper()
	if fim := a.fim(id); fim == nil || !fim.Equal(esperado) {
		a.t.Errorf("fim = %v, esperado %v", fim, esperado)
	}
}

func (a *ambiente) transacao(fn func(pgx.Tx) error) {
	a.t.Helper()
	if err := banco.EmTransacao(ctx, a.pool, fn); err != nil {
		a.t.Fatal(err)
	}
}

func (a *ambiente) registrar(autor uuid.UUID, tipo, dados string, quando time.Time) uuid.UUID {
	a.t.Helper()
	id := uuid.New()
	a.executar(`INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia, dados)
		VALUES ($1, $2, $3, $4, $5, '2026-12-22', $6)`, id, a.familia.Paciente, tipo, autor, quando, dados)
	return id
}

// instante tem a precisão do PostgreSQL, para comparar com o que volta dele.
func instante(ha time.Duration) time.Time {
	return time.Now().Add(-ha).UTC().Truncate(time.Microsecond)
}

// RF-11: o plantão novo encerra o anterior.
func TestAssumir(t *testing.T) {
	a := novoAmbiente(t)
	ana, bia := a.familia.Cuidadoras[0], a.familia.Cuidadoras[1]
	outra := testebanco.Familia(t, a.pool)
	alheio := a.abrir(outra.Paciente, outra.Cuidadoras[0], instante(time.Hour))

	primeira := a.assumir(ana, http.StatusCreated)
	if primeira.TurnoAnterior != nil {
		t.Errorf("turno anterior = %+v, esperado null", primeira.TurnoAnterior)
	}
	if p := primeira.Plantao; p.Cuidadora != (Pessoa{ID: ana, Nome: "Cuidadora Um"}) || p.Fim != nil {
		t.Errorf("plantão = %+v", p)
	}

	segunda := a.assumir(bia, http.StatusCreated)
	if segunda.TurnoAnterior == nil {
		t.Fatal("sem turno anterior")
	}
	anterior := segunda.TurnoAnterior.Plantao
	if anterior.ID != primeira.Plantao.ID || anterior.Cuidadora.ID != ana {
		t.Errorf("anterior = %+v", anterior)
	}
	if anterior.Fim == nil || !anterior.Fim.Equal(segunda.Plantao.Inicio) {
		t.Errorf("fim do anterior = %v, início do novo = %v", anterior.Fim, segunda.Plantao.Inicio)
	}
	a.terminouEm(primeira.Plantao.ID, segunda.Plantao.Inicio)
	if atual := a.consultar(a.familia.Responsavel); atual == nil || atual.ID != segunda.Plantao.ID {
		t.Errorf("atual = %+v", atual)
	}
	if a.fim(alheio) != nil {
		t.Error("o plantão de outro paciente terminou")
	}
}

// RF-11: a resposta segue o esquema `Registro` do contrato.
func TestResumoDoTurno(t *testing.T) {
	a := novoAmbiente(t)
	ana, bia, celia := a.familia.Cuidadoras[0], a.familia.Cuidadoras[1], a.familia.Cuidadoras[2]
	inicio := instante(8 * time.Hour)
	a.abrir(a.familia.Paciente, ana, inicio)

	a.registrar(ana, "liquido", `{"ml": 100}`, inicio.Add(-time.Microsecond))
	noInicio := a.registrar(ana, "liquido", `{"ml": 200}`, inicio)
	almoco := a.registrar(ana, "refeicao", `{"refeicao": "almoco", "comeu": "tudo"}`, inicio.Add(time.Hour))
	jantar := a.registrar(ana, "refeicao", `{"refeicao": "jantar", "comeu": "tudo"}`, inicio.Add(2*time.Hour))
	// O relato divergente ficou fora do turno, e a marca aparece mesmo assim.
	a.registrar(celia, "refeicao", `{"refeicao": "almoco", "comeu": "nada"}`, inicio.Add(-time.Hour))
	anulado := a.registrar(ana, "refeicao", `{"refeicao": "jantar", "comeu": "nada"}`, inicio.Add(2*time.Hour))
	a.executar(`UPDATE registros SET anulado_em = now(), anulado_por = $2, anulado_motivo = 'engano' WHERE id = $1`, anulado, ana)
	a.registrar(ana, "liquido", `{"ml": 300}`, time.Now().Add(4*time.Minute))
	outra := testebanco.Familia(t, a.pool)
	a.executar(`INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia)
		VALUES (gen_random_uuid(), $1, 'sono', $2, $3, '2026-12-22')`, outra.Paciente, outra.Cuidadoras[0], inicio.Add(time.Hour))

	dada, repetida := uuid.New(), uuid.New()
	remedio, prescricao := a.prescrever(ana)
	prevista := inicio.Add(3 * time.Hour)
	const dose = `INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, gravado_em, dia, remedio_id,
			prescricao_id, prevista_para, resultado, quantidade, conflito_com)
		VALUES ($1, $2, 'dose', $3, $4, $4, '2026-12-22', $5, $6, $7, 'dada', 1.5, $8)`
	a.executar(dose, dada, a.familia.Paciente, ana, prevista, remedio, prescricao, prevista, nil)
	a.executar(dose, repetida, a.familia.Paciente, celia, prevista.Add(time.Minute), remedio, prescricao, prevista, dada)

	registros := a.assumir(bia, http.StatusCreated).TurnoAnterior.Registros
	var ids []string
	for _, r := range registros {
		ids = append(ids, r["id"].(string))
	}
	esperados := []string{repetida.String(), dada.String(), jantar.String(), almoco.String(), noInicio.String()}
	if !reflect.DeepEqual(ids, esperados) {
		t.Fatalf("registros = %v, esperado %v", ids, esperados)
	}

	texto := func(i time.Time) string { return i.Format(time.RFC3339Nano) }
	esperado := map[string]any{
		"id": repetida.String(), "tipo": "dose",
		"autor":       map[string]any{"id": celia.String(), "nome": "Cuidadora Três"},
		"ocorrido_em": texto(prevista.Add(time.Minute)), "gravado_em": texto(prevista.Add(time.Minute)),
		"dia": "2026-12-22", "dados": nil, "texto": "", "importante": false, "divergente": false,
		"fora_do_limite": false, "anulacao": nil,
		"dose": map[string]any{
			"prescricao_id": prescricao.String(), "remedio_id": remedio.String(),
			"remedio_nome": "Remédio Fictício", "unidade": "comprimido", "prevista_para": texto(prevista),
			"resultado": "dada", "quantidade": "1.5", "motivo": "", "local_aplicacao": nil,
		},
		"conflito": map[string]any{"com": dada.String(), "resolucao": nil, "resolvido_por": nil, "resolvido_em": nil},
	}
	if !reflect.DeepEqual(registros[0], esperado) {
		t.Errorf("dose = %v\nesperado %v", registros[0], esperado)
	}
	if registros[1]["conflito"] != nil {
		t.Errorf("a dose válida veio com conflito: %v", registros[1])
	}
	if registros[2]["divergente"] != false {
		t.Error("o relato anulado gerou divergência")
	}
	refeicao := registros[3]
	if refeicao["divergente"] != true || refeicao["dose"] != nil ||
		!reflect.DeepEqual(refeicao["dados"], map[string]any{"refeicao": "almoco", "comeu": "tudo"}) {
		t.Errorf("almoço = %v", refeicao)
	}
}

// prescrever cadastra um remédio com uma prescrição fixa.
func (a *ambiente) prescrever(autor uuid.UUID) (remedio, prescricao uuid.UUID) {
	a.t.Helper()
	remedio, prescricao = uuid.New(), uuid.New()
	a.executar(`INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Remédio Fictício', 'comprimido', 'oral', 30, false, 10)`, remedio, a.familia.Paciente)
	a.executar(`INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, autor_id)
		VALUES ($1, $2, $3, $1, 'fixa', 1.5, '{08:00}', '2026-12-01', $4)`, prescricao, a.familia.Paciente, remedio, autor)
	return remedio, prescricao
}

// O conflito resolvido mostra quem resolveu e quando.
func TestResumoComConflitoResolvido(t *testing.T) {
	a := novoAmbiente(t)
	ana := a.familia.Cuidadoras[0]
	inicio, resolvido := instante(3*time.Hour), instante(time.Hour)
	a.abrir(a.familia.Paciente, ana, inicio)
	remedio, prescricao := a.prescrever(ana)
	dada, repetida := uuid.New(), uuid.New()
	for _, d := range []struct {
		id  uuid.UUID
		com *uuid.UUID
	}{{dada, nil}, {repetida, &dada}} {
		a.executar(`INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia, remedio_id,
				prescricao_id, prevista_para, resultado, quantidade, conflito_com)
			VALUES ($1, $2, 'dose', $3, $4, '2026-12-22', $5, $6, $4, 'dada', 1, $7)`,
			d.id, a.familia.Paciente, ana, inicio.Add(time.Minute), remedio, prescricao, d.com)
	}
	a.executar(`UPDATE registros SET conflito_resolucao = 'dose_a_mais', conflito_resolvido_por = $2,
		conflito_resolvido_em = $3 WHERE id = $1`, repetida, a.familia.Responsavel, resolvido)

	esperado := map[string]any{"com": dada.String(), "resolucao": "dose_a_mais",
		"resolvido_por": map[string]any{"id": a.familia.Responsavel.String(), "nome": "Responsável Fictício"},
		"resolvido_em":  resolvido.Format(time.RFC3339Nano)}
	for _, r := range a.assumir(a.familia.Cuidadoras[1], http.StatusCreated).TurnoAnterior.Registros {
		if r["id"] == repetida.String() {
			if !reflect.DeepEqual(r["conflito"], esperado) {
				t.Errorf("conflito = %v, esperado %v", r["conflito"], esperado)
			}
			return
		}
	}
	t.Error("o relato em conflito não veio")
}

// A repetição devolve o mesmo resumo: a primeira resposta pode ter se perdido.
func TestAssumirDeNovo(t *testing.T) {
	a := novoAmbiente(t)
	ana, bia := a.familia.Cuidadoras[0], a.familia.Cuidadoras[1]
	inicio := instante(2 * time.Hour)
	a.abrir(a.familia.Paciente, ana, inicio)
	a.registrar(ana, "sono", `{"opcao": "bem"}`, inicio.Add(time.Hour))

	primeira := a.assumir(bia, http.StatusCreated)
	segunda := a.assumir(bia, http.StatusOK)
	if !reflect.DeepEqual(primeira, segunda) {
		t.Errorf("repetição = %+v, esperado %+v", segunda, primeira)
	}
	if n := a.contar(`SELECT count(*) FROM plantoes`); n != 2 {
		t.Errorf("plantões = %d, esperado 2", n)
	}
}

func TestSimultaneo(t *testing.T) {
	a := novoAmbiente(t)
	for rodada := range 15 {
		a.executar(`DELETE FROM plantoes`)
		var respostas [2]*httptest.ResponseRecorder
		var espera sync.WaitGroup
		largada := make(chan struct{})
		for i := range respostas {
			pedido := a.pedido(a.familia.Cuidadoras[i], "POST", "/assumir")
			espera.Go(func() {
				<-largada
				respostas[i] = a.enviar(pedido)
			})
		}
		close(largada)
		espera.Wait()
		for _, w := range respostas {
			if w.Code != http.StatusCreated {
				t.Fatalf("rodada %d: resposta = %d %s", rodada, w.Code, w.Body)
			}
		}
		if n := a.contar(`SELECT count(*) FROM plantoes WHERE fim IS NULL`); n != 1 {
			t.Fatalf("rodada %d: abertos = %d, esperado 1", rodada, n)
		}
		if n := a.contar(`SELECT count(*) FROM plantoes f JOIN plantoes n ON n.inicio = f.fim AND n.fim IS NULL`); n != 1 {
			t.Fatalf("rodada %d: o encerrado não termina no início do novo", rodada)
		}
	}
}

func TestResponsavelNaoAssume(t *testing.T) {
	a := novoAmbiente(t)
	w := a.enviar(a.pedido(a.familia.Responsavel, "POST", "/assumir"))
	if w.Code != http.StatusForbidden || a.contar(`SELECT count(*) FROM plantoes`) != 0 {
		t.Errorf("resposta = %d %s, esperado 403 sem plantão", w.Code, w.Body)
	}
}

// RF-11: o plantão termina sozinho depois de 24 horas.
func TestVinteEQuatroHoras(t *testing.T) {
	a := novoAmbiente(t)
	ana := a.familia.Cuidadoras[0]
	inicio := instante(30 * time.Hour)
	limite := inicio.Add(24 * time.Hour)
	vencido := a.abrir(a.familia.Paciente, ana, inicio)
	depois := a.registrar(ana, "liquido", `{"ml": 100}`, limite)
	dentro := a.registrar(ana, "liquido", `{"ml": 200}`, limite.Add(-time.Microsecond))

	a.transacao(func(tx pgx.Tx) error {
		antes, err := Atual(ctx, tx, a.familia.Paciente, limite.Add(-time.Microsecond))
		if err != nil {
			return err
		}
		if antes == nil || antes.ID != vencido || antes.Cuidadora.ID != ana {
			t.Errorf("antes das 24 horas = %+v", antes)
		}
		noLimite, err := Atual(ctx, tx, a.familia.Paciente, limite)
		if noLimite != nil {
			t.Errorf("com 24 horas = %+v, esperado nil", noLimite)
		}
		return err
	})
	if atual := a.consultar(ana); atual != nil {
		t.Errorf("GET = %+v, esperado null", atual)
	}
	if a.fim(vencido) != nil {
		t.Error("a consulta encerrou o plantão")
	}

	// A mesma cuidadora abre outro, e o vencido termina no limite, e não agora.
	nova := a.assumir(ana, http.StatusCreated)
	a.terminouEm(vencido, limite)
	turno := nova.TurnoAnterior
	if turno == nil || turno.Plantao.ID != vencido || len(turno.Registros) != 2 ||
		turno.Registros[0]["id"] != depois.String() || turno.Registros[1]["id"] != dentro.String() {
		t.Errorf("turno anterior = %+v", turno)
	}
}

func TestVencer(t *testing.T) {
	a := novoAmbiente(t)
	outra, terceira := testebanco.Familia(t, a.pool), testebanco.Familia(t, a.pool)
	agora := instante(0)
	noLimite := a.abrir(a.familia.Paciente, a.familia.Cuidadoras[0], agora.Add(-24*time.Hour))
	antigo := a.abrir(outra.Paciente, outra.Cuidadoras[0], agora.Add(-50*time.Hour))
	recente := a.abrir(terceira.Paciente, terceira.Cuidadoras[0], agora.Add(-24*time.Hour+time.Microsecond))
	for _, esperado := range []int{2, 0} {
		a.transacao(func(tx pgx.Tx) error {
			n, err := Vencer(ctx, tx, agora)
			if n != esperado {
				t.Errorf("vencidos = %d, esperado %d", n, esperado)
			}
			return err
		})
	}
	a.terminouEm(noLimite, agora)
	a.terminouEm(antigo, agora.Add(-26*time.Hour))
	if a.fim(recente) != nil {
		t.Error("o plantão com menos de 24 horas terminou")
	}
}

func TestEncerrarDe(t *testing.T) {
	a := novoAmbiente(t)
	ana, bia := a.familia.Cuidadoras[0], a.familia.Cuidadoras[1]
	outra := testebanco.Familia(t, a.pool)
	a.executar(`INSERT INTO membros (paciente_id, usuario_id, papel) VALUES ($1, $2, 'cuidadora')`, outra.Paciente, ana)
	agora := instante(0)
	daAna := a.abrir(a.familia.Paciente, ana, agora.Add(-time.Hour))
	emOutro := a.abrir(outra.Paciente, ana, agora.Add(-30*time.Hour))
	encerrar := func(paciente, cuidadora uuid.UUID) {
		t.Helper()
		a.transacao(func(tx pgx.Tx) error { return EncerrarDe(ctx, tx, paciente, cuidadora, agora) })
	}

	encerrar(a.familia.Paciente, bia)
	if a.fim(daAna) != nil {
		t.Error("o plantão de outra cuidadora terminou")
	}
	encerrar(a.familia.Paciente, ana)
	a.terminouEm(daAna, agora)
	if a.fim(emOutro) != nil {
		t.Error("o plantão em outro paciente terminou")
	}
	encerrar(outra.Paciente, ana)
	a.terminouEm(emOutro, agora.Add(-6*time.Hour))
}

// RF-13: a remoção em curso não deixa plantão aberto de quem perdeu o vínculo,
// em qualquer ordem dos dois passos dela.
func TestAssumirDuranteRemocao(t *testing.T) {
	const remover = `UPDATE membros SET situacao = 'removido' WHERE paciente_id = $1 AND usuario_id = $2`
	t.Run("encerra e depois remove", func(t *testing.T) {
		a := novoAmbiente(t)
		ana := a.familia.Cuidadoras[0]
		pedido := a.pedido(ana, "POST", "/assumir")
		resposta := make(chan *httptest.ResponseRecorder, 1)
		a.transacao(func(tx pgx.Tx) error {
			if err := EncerrarDe(ctx, tx, a.familia.Paciente, ana, time.Now()); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, remover, a.familia.Paciente, ana); err != nil {
				return err
			}
			go func() { resposta <- a.enviar(pedido) }()
			a.esperarTrava()
			return nil
		})
		if w := <-resposta; w.Code != http.StatusNotFound {
			t.Errorf("resposta = %d %s, esperado 404", w.Code, w.Body)
		}
		if n := a.contar(`SELECT count(*) FROM plantoes`); n != 0 {
			t.Errorf("plantões = %d, esperado 0", n)
		}
	})
	t.Run("remove e depois encerra", func(t *testing.T) {
		a := novoAmbiente(t)
		ana := a.familia.Cuidadoras[0]
		a.transacao(func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, remover, a.familia.Paciente, ana); err != nil {
				return err
			}
			a.assumir(ana, http.StatusCreated)
			return EncerrarDe(ctx, tx, a.familia.Paciente, ana, time.Now())
		})
		if n := a.contar(`SELECT count(*) FROM plantoes WHERE fim IS NULL`); n != 0 {
			t.Errorf("abertos = %d, esperado 0", n)
		}
	})
}

// esperarTrava volta quando alguma conexão deste banco espera por uma trava.
func (a *ambiente) esperarTrava() {
	a.t.Helper()
	for range 200 {
		if a.contar(`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`) > 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	a.t.Error("ninguém esperou pela trava")
}

func TestSemPlantao(t *testing.T) {
	a := novoAmbiente(t)
	for _, usuario := range []uuid.UUID{a.familia.Responsavel, a.familia.Cuidadoras[0]} {
		w := a.enviar(a.pedido(usuario, "GET", ""))
		if w.Code != http.StatusOK || w.Body.String() != "null\n" {
			t.Errorf("resposta = %d %q, esperado 200 null", w.Code, w.Body)
		}
	}
}

// Quem ficou mais de 24 horas também anotou depois do fim gravado.
func TestResumoDepoisDas24Horas(t *testing.T) {
	a := novoAmbiente(t)
	ana := a.familia.Cuidadoras[0]
	inicio := instante(30 * time.Hour)
	a.abrir(a.familia.Paciente, ana, inicio)
	dentro := a.registrar(ana, "liquido", `{"ml": 100}`, inicio.Add(23*time.Hour))
	depois := a.registrar(ana, "liquido", `{"ml": 200}`, inicio.Add(29*time.Hour))

	turno := a.assumir(a.familia.Cuidadoras[1], http.StatusCreated).TurnoAnterior
	var ids []string
	for _, r := range turno.Registros {
		ids = append(ids, r["id"].(string))
	}
	if esperados := []string{depois.String(), dentro.String()}; !reflect.DeepEqual(ids, esperados) {
		t.Fatalf("registros = %v, esperado %v", ids, esperados)
	}
}
