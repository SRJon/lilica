package registro_test

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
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

// hoje é o dia de `agora`, 15h em São Paulo.
var hoje = time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)

func (c cenario) resumo(t *testing.T, dia, quando time.Time) (r registro.Resumo) {
	t.Helper()
	err := pgx.BeginFunc(t.Context(), c.pool, func(tx pgx.Tx) (err error) {
		r, err = registro.ResumirDia(t.Context(), tx, c.responsavel(), dia, quando)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func (c cenario) exigirDoses(t *testing.T, dia, quando time.Time, quer registro.ContagemDeDoses) {
	t.Helper()
	if obtida := c.resumo(t, dia, quando).Doses; obtida != quer {
		t.Fatalf("doses de %s = %+v, quer %+v", dia.Format(time.DateOnly), obtida, quer)
	}
}

func (c cenario) horarios(t *testing.T, r remedioFixo, horarios ...string) {
	t.Helper()
	c.executar(t, `UPDATE prescricoes SET horarios = $2 WHERE id = $1`, r.prescricao, horarios)
}

// relatar grava qualquer tipo que não seja dose, com a hora do fato.
func (c cenario) relatar(t *testing.T, tipo, dados string, quando time.Time, importante bool) uuid.UUID {
	t.Helper()
	e := c.entrada(tipo, dados)
	e.OcorridoEm, e.Importante = quando, importante
	if _, _, err := registro.Registrar(t.Context(), c.pool, c.cuidadora, e, quando); err != nil {
		t.Fatal(err)
	}
	return e.ID
}

// pedirResumo passa pelo Autenticar e pelo Proteger de verdade.
func (c cenario) pedirResumo(t *testing.T, saida *bytes.Buffer, usuario uuid.UUID, consulta string) *httptest.ResponseRecorder {
	t.Helper()
	token := uuid.NewString()
	c.executar(t, `INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	mux := http.NewServeMux()
	for _, rota := range registro.Rotas(c.pool) {
		mux.Handle(rota.Metodo+" "+rota.Padrao, conta.Novo(c.pool, config.Config{URLPublica: "https://lilica.example"}).
			Autenticar(acesso.Proteger(c.pool, rota)))
	}
	r := httptest.NewRequest(http.MethodGet, "/api/pacientes/"+c.Paciente.String()+"/resumo"+consulta, nil)
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	web.Registrar(slog.New(slog.NewTextHandler(saida, &slog.HandlerOptions{Level: slog.LevelDebug})), mux).ServeHTTP(w, r)
	return w
}

func TestRefeicaoEDiario(t *testing.T) { // RF-23
	c := novo(t)
	jantar := c.refeicao(t, c.cuidadora, "jantar", "pouco", "", 2)
	cafe := c.refeicao(t, c.outra(), "cafe", "tudo", "Pediu mais.", 0)
	diario := c.diario(t)
	c.relatar(t, "liquido", `{"ml":200}`, ocorrido, false)
	c.relatar(t, "liquido", `{"ml":150}`, ocorrido, false)

	r := c.resumo(t, hoje, agora)
	if r.Dia != "2026-12-22" || r.LiquidoMl != 350 || len(r.Importantes) != 0 {
		t.Errorf("resumo = %+v", r)
	}
	// O café vem antes do jantar, mesmo com o relato mais antigo.
	if len(r.Refeicoes) != 2 || r.Refeicoes[0].Refeicao != "cafe" || r.Refeicoes[1].Refeicao != "jantar" {
		t.Fatalf("refeições = %+v, quer café e jantar", r.Refeicoes)
	}
	um, dois := r.Refeicoes[0], r.Refeicoes[1]
	if !slices.Equal(ids(um.Registros), []uuid.UUID{cafe}) || um.Divergente || um.Registros[0].Autor.Nome != "Cuidadora Dois" || um.Registros[0].Texto != "Pediu mais." {
		t.Errorf("café = %+v", um)
	}
	if !slices.Equal(ids(dois.Registros), []uuid.UUID{jantar}) || dois.Divergente || dois.Registros[0].Autor.Nome != "Cuidadora Um" {
		t.Errorf("jantar = %+v", dois)
	}
	if !slices.Equal(ids(r.Diarios), []uuid.UUID{diario}) || r.Diarios[0].Autor.Nome != "Cuidadora Um" {
		t.Errorf("diários = %+v", r.Diarios)
	}
}

// RF-24: as duas respostas saem como foram escritas, no formato do contrato.
func TestDivergencia(t *testing.T) {
	c := novo(t)
	tudo := c.refeicao(t, c.cuidadora, "almoco", "tudo", "", 0)
	nada := c.refeicao(t, c.outra(), "almoco", "nada", "Deixou o prato cheio.", -10)
	c.refeicao(t, c.cuidadora, "cafe", "tudo", "", -200)
	v := lerCorpo(t, c.pedirResumo(t, &bytes.Buffer{}, c.Responsavel, "?dia=2026-12-22"), http.StatusOK)
	refeicoes, _ := v["refeicoes"].([]any)
	if len(refeicoes) != 2 {
		t.Fatalf("refeições = %v, quer café e almoço", refeicoes)
	}
	cafe, _ := refeicoes[0].(map[string]any)
	almoco, _ := refeicoes[1].(map[string]any)
	registros, _ := almoco["registros"].([]any)
	if cafe["divergente"] != false || almoco["divergente"] != true || almoco["refeicao"] != "almoco" || len(almoco) != 3 || len(registros) != 2 {
		t.Fatalf("café = %v, almoço = %v", cafe, almoco)
	}
	um := registroJSON(tudo, "refeicao", pessoaJSON(c.Cuidadoras[0], "Cuidadora Um"), "2026-12-22T15:40:00Z", "",
		map[string]any{"refeicao": "almoco", "comeu": "tudo"})
	dois := registroJSON(nada, "refeicao", pessoaJSON(c.Cuidadoras[1], "Cuidadora Dois"), "2026-12-22T15:30:00Z", "Deixou o prato cheio.",
		map[string]any{"refeicao": "almoco", "comeu": "nada"})
	um["divergente"], dois["divergente"] = true, true
	exigirJSON(t, registros[0], um)
	exigirJSON(t, registros[1], dois)
}

func TestContaDoses(t *testing.T) {
	c := novo(t)
	c.remedioFixo(t) // atrasada
	futura := c.remedioFixo(t)
	c.horarios(t, futura, "20:00")
	c.dar(t, c.cuidadora, c.remedioFixo(t), dose.Dada, 5)
	c.dar(t, c.cuidadora, c.remedioFixo(t), dose.Recusada, 5)
	c.dar(t, c.cuidadora, c.remedioFixo(t), dose.NaoDada, 5)
	dupla := c.remedioFixo(t)
	c.dar(t, c.cuidadora, dupla, dose.Dada, 5)
	segunda := c.dar(t, c.outra(), dupla, dose.Dada, 10)
	quer := registro.ContagemDeDoses{Previstas: 6, Dadas: 2, Recusadas: 1, NaoDadas: 1, Atrasadas: 1, EmConflito: 1}
	c.exigirDoses(t, hoje, agora, quer)

	// Só o conflito aberto conta.
	c.executar(t, `UPDATE registros SET conflito_resolucao = 'dose_a_mais', conflito_resolvido_por = $2, conflito_resolvido_em = $3 WHERE id = $1`,
		segunda, c.Responsavel, agora)
	quer.EmConflito = 0
	c.exigirDoses(t, hoje, agora, quer)
}

// A recusa posterior à dose dada também é conflito (RF-05), e a dose segue dada.
func TestRecusaEmConflito(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	c.dar(t, c.cuidadora, r, dose.Dada, 5)
	c.dar(t, c.outra(), r, dose.Recusada, 10)
	c.exigirDoses(t, hoje, agora, registro.ContagemDeDoses{Previstas: 1, Dadas: 1, EmConflito: 1})
}

// RF-32: a dose que pede conferência e já passou da hora segue sem registro. Quem
// está longe precisa vê-la entre as atrasadas. A das 20h ainda não atrasou.
func TestConferirAntes(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	c.horarios(t, r, "08:00", "20:00")
	antiga := uuid.New()
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, encerrada_em, substituida_por, autor_id)
		VALUES ($1, $2, $3, $1, 'fixa', 1, '{06:00}', '2026-11-01', '2026-12-22T10:00:00Z', $4, $5)`, antiga, c.Paciente, r.remedio, r.prescricao, c.Responsavel)
	c.executar(t, `INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, gravado_em, dia, remedio_id, prescricao_id, prevista_para, resultado, quantidade)
		VALUES ($1, $2, 'dose', $3, '2026-12-22T09:05:00Z', '2026-12-22T12:00:00Z', '2026-12-22', $4, $5, '2026-12-22T09:00:00Z', 'dada', 1)`,
		uuid.New(), c.Paciente, c.Cuidadoras[0], r.remedio, antiga)

	situacoes := []string{}
	err := pgx.BeginFunc(t.Context(), c.pool, func(tx pgx.Tx) error {
		doses, err := dose.DoDia(t.Context(), tx, c.responsavel(), hoje, agora)
		for _, d := range doses {
			situacoes = append(situacoes, d.Situacao)
		}
		return err
	})
	if quer := []string{dose.Dada, dose.ConferirAntes, dose.ConferirAntes}; err != nil || !slices.Equal(situacoes, quer) {
		t.Fatalf("cenário: situações = %v, err = %v, quer %v", situacoes, err, quer)
	}
	c.exigirDoses(t, hoje, agora, registro.ContagemDeDoses{Previstas: 3, Dadas: 1, Atrasadas: 1})
	// Na hora exata ela ainda não atrasou, como na tela Hoje.
	c.exigirDoses(t, hoje, prevista, registro.ContagemDeDoses{Previstas: 3, Dadas: 1})
}

// O contrato conta só as doses com horário.
func TestSeNecessarioForaDaContagem(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	c.executar(t, `UPDATE prescricoes SET tipo = 'se_necessario', horarios = '{}', intervalo_minimo_min = 60, maximo_dia = 4 WHERE id = $1`, r.prescricao)
	e := r.envio(dose.Dada, 0)
	e.PrevistaPara = nil
	if _, err := dose.Registrar(t.Context(), c.pool, c.cuidadora, e, agora); err != nil {
		t.Fatal(err)
	}
	c.exigirDoses(t, hoje, agora, registro.ContagemDeDoses{})
}

func TestOntemHojeEAmanha(t *testing.T) {
	c := novo(t)
	c.horarios(t, c.remedioFixo(t), "08:00", "20:00")
	c.exigirDoses(t, hoje.AddDate(0, 0, -1), agora, registro.ContagemDeDoses{Previstas: 2, Atrasadas: 2})
	c.exigirDoses(t, hoje, agora, registro.ContagemDeDoses{Previstas: 2, Atrasadas: 1})
	c.exigirDoses(t, hoje.AddDate(0, 0, 1), agora, registro.ContagemDeDoses{Previstas: 2})
}

// 23h50 e 0h10 em São Paulo caem no mesmo dia em UTC.
func TestViradaDoDia(t *testing.T) {
	c := novo(t)
	antes := time.Date(2026, 12, 22, 23, 50, 0, 0, fusoSP)
	depois := antes.Add(20 * time.Minute)
	noDia := c.relatar(t, "diario", `{"como_passou":"bem"}`, antes, false)
	noSeguinte := c.relatar(t, "diario", `{"como_passou":"mal"}`, depois, false)
	// A dose das 23h50, dada à 0h10, conta no dia em que era prevista.
	r := c.remedioFixo(t)
	c.horarios(t, r, "23:50")
	e := r.envio(dose.Dada, 0)
	e.PrevistaPara, e.OcorridoEm = &antes, depois
	if _, err := dose.Registrar(t.Context(), c.pool, c.cuidadora, e, depois); err != nil {
		t.Fatal(err)
	}

	um, dois := c.resumo(t, hoje, depois), c.resumo(t, hoje.AddDate(0, 0, 1), depois)
	if !slices.Equal(ids(um.Diarios), []uuid.UUID{noDia}) || um.Doses != (registro.ContagemDeDoses{Previstas: 1, Dadas: 1}) {
		t.Errorf("dia 22 = %+v", um)
	}
	if !slices.Equal(ids(dois.Diarios), []uuid.UUID{noSeguinte}) || dois.Doses != (registro.ContagemDeDoses{Previstas: 1}) {
		t.Errorf("dia 23 = %+v", dois)
	}
}

func TestImportantes(t *testing.T) {
	c := novo(t)
	queda := c.relatar(t, "ocorrencia", `{"ocorrencia":"queda"}`, ocorrido, true)
	c.relatar(t, "ocorrencia", `{"ocorrencia":"dor"}`, ocorrido.Add(time.Minute), false)
	c.diario(t)
	w := c.pedirResumo(t, &bytes.Buffer{}, c.Responsavel, "?dia=2026-12-22")
	var r registro.Resumo
	if err := json.Unmarshal(w.Body.Bytes(), &r); err != nil || w.Code != http.StatusOK {
		t.Fatalf("resposta = %d %s, err = %v", w.Code, w.Body, err)
	}
	if !slices.Equal(ids(r.Importantes), []uuid.UUID{queda}) {
		t.Errorf("importantes = %v, quer só a queda", ids(r.Importantes))
	}
	if !strings.HasPrefix(w.Body.String(), `{"dia":"2026-12-22","importantes":[{`) {
		t.Errorf("a ocorrência importante não vem primeiro: %s", w.Body)
	}
}

func TestAnuladoFora(t *testing.T) {
	c := novo(t)
	valido := c.refeicao(t, c.cuidadora, "almoco", "tudo", "", 0)
	c.anular(t, c.responsavel(), c.refeicao(t, c.outra(), "almoco", "nada", "", 1))
	c.anular(t, c.responsavel(), c.refeicao(t, c.outra(), "cafe", "nada", "", 1))
	c.anular(t, c.responsavel(), c.diario(t))
	c.anular(t, c.responsavel(), c.relatar(t, "liquido", `{"ml":200}`, ocorrido, false))
	c.anular(t, c.responsavel(), c.relatar(t, "ocorrencia", `{"ocorrencia":"queda"}`, ocorrido, true))
	// A dose anulada volta a faltar.
	c.anular(t, c.responsavel(), c.dar(t, c.cuidadora, c.remedioFixo(t), dose.Dada, 5))

	r := c.resumo(t, hoje, agora)
	if len(r.Refeicoes) != 1 || r.Refeicoes[0].Divergente || !slices.Equal(ids(r.Refeicoes[0].Registros), []uuid.UUID{valido}) {
		t.Errorf("refeições = %+v, quer só o almoço válido, sem marca", r.Refeicoes)
	}
	if len(r.Diarios) != 0 || len(r.Importantes) != 0 || r.LiquidoMl != 0 {
		t.Errorf("resumo = %+v, quer sem os anulados", r)
	}
	if quer := (registro.ContagemDeDoses{Previstas: 1, Atrasadas: 1}); r.Doses != quer {
		t.Errorf("doses = %+v, quer %+v", r.Doses, quer)
	}
}

// O conflito do relato anulado acabou, mesmo sem resolução gravada.
func TestConflitoAnulado(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	c.dar(t, c.cuidadora, r, dose.Dada, 5)
	segunda := c.dar(t, c.outra(), r, dose.Dada, 10)
	c.executar(t, `UPDATE registros SET anulado_em = $2, anulado_por = $3, anulado_motivo = 'Engano' WHERE id = $1`, segunda, agora, c.Responsavel)
	c.exigirDoses(t, hoje, agora, registro.ContagemDeDoses{Previstas: 1, Dadas: 1})
}

func TestDiaVazio(t *testing.T) {
	c := novo(t)
	for _, dia := range []string{"2026-12-22", "0000-01-01", "9999-12-31"} {
		w := c.pedirResumo(t, &bytes.Buffer{}, c.Cuidadoras[0], "?dia="+dia)
		quer := `{"dia":"` + dia + `","importantes":[],"refeicoes":[],"diarios":[],` +
			`"doses":{"previstas":0,"dadas":0,"recusadas":0,"nao_dadas":0,"atrasadas":0,"em_conflito":0},"liquido_ml":0}`
		if corpo := strings.TrimSpace(w.Body.String()); w.Code != http.StatusOK || corpo != quer {
			t.Errorf("resposta = %d %s, quer %s", w.Code, corpo, quer)
		}
	}
}

// O resumo não tem página: o dia cheio sai inteiro.
func TestDiaCheio(t *testing.T) {
	c := novo(t)
	c.encher(t, 60, ocorrido)
	if n := len(c.resumo(t, hoje, agora).Diarios); n != 60 {
		t.Fatalf("diários = %d, quer 60", n)
	}
}

// Os dois fusos distam 25 horas, então ao menos um está em outro dia que não o de UTC.
func TestSemDiaValeHoje(t *testing.T) {
	c := novo(t)
	for _, nome := range []string{"Pacific/Kiritimati", "Pacific/Pago_Pago"} {
		fuso, err := time.LoadLocation(nome)
		if err != nil {
			t.Fatal(err)
		}
		c.executar(t, `UPDATE pacientes SET fuso = $2 WHERE id = $1`, c.Paciente, nome)
		antes := time.Now().In(fuso).Format(time.DateOnly)
		v := lerCorpo(t, c.pedirResumo(t, &bytes.Buffer{}, c.Responsavel, ""), http.StatusOK)
		if v["dia"] != antes && v["dia"] != time.Now().In(fuso).Format(time.DateOnly) {
			t.Errorf("%s: dia = %v, quer %s", nome, v["dia"], antes)
		}
	}
}

func TestConsultaDoResumoInvalida(t *testing.T) {
	c := novo(t)
	for consulta, campo := range map[string]string{
		"?dia=22-12-2026": "dia", "?dia=2026-02-30": "dia", "?dia=": "dia", "?dia=2026-12-22&dia=2026-12-23": "dia",
		"?data=2026-12-22": "data", "?dia=%zz": "consulta",
	} {
		exigirErro(t, c.pedirResumo(t, &bytes.Buffer{}, c.Responsavel, consulta), http.StatusUnprocessableEntity, "entrada_invalida", campo)
	}
}

func TestResumoDeOutraFamilia(t *testing.T) {
	c := novo(t)
	c.refeicao(t, c.cuidadora, "almoco", "tudo", "", 0)
	c.relatar(t, "liquido", `{"ml":200}`, ocorrido, false)
	c.remedioFixo(t)
	vizinha := cenario{FamiliaFicticia: testebanco.Familia(t, c.pool), pool: c.pool}
	exigirErro(t, c.pedirResumo(t, &bytes.Buffer{}, vizinha.Responsavel, "?dia=2026-12-22"), http.StatusNotFound, "nao_encontrado", "")
	r := vizinha.resumo(t, hoje, agora)
	if len(r.Refeicoes) != 0 || r.LiquidoMl != 0 || r.Doses != (registro.ContagemDeDoses{}) {
		t.Errorf("a vizinha vê %+v", r)
	}
}

// Um valor que o servidor não conhece vira erro, e não refeição que some.
func TestRefeicaoDesconhecida(t *testing.T) {
	c := novo(t)
	c.executar(t, `INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia, dados)
		VALUES ($1, $2, 'refeicao', $3, $4, $5, '{"refeicao":"merenda","quanto":"tudo"}')`,
		uuid.New(), c.Paciente, c.Cuidadoras[0], ocorrido, hoje)
	lerCorpo(t, c.pedirResumo(t, &bytes.Buffer{}, c.Responsavel, "?dia=2026-12-22"), http.StatusInternalServerError)
}

// Nem o sucesso nem a falha do banco levam conteúdo para o log.
func TestResumoForaDoLog(t *testing.T) {
	c := novo(t)
	var saida bytes.Buffer
	anterior := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&saida, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(anterior) })

	c.refeicao(t, c.cuidadora, "almoco", "metade", "Comeu devagar.", 0)
	c.dar(t, c.cuidadora, c.remedioFixo(t), dose.Recusada, 5)
	lerCorpo(t, c.pedirResumo(t, &saida, c.Responsavel, "?dia=2026-12-22"), http.StatusOK)
	lerCorpo(t, c.pedirResumo(t, &saida, c.Responsavel, "?dia=segredo"), http.StatusUnprocessableEntity)
	c.executar(t, `ALTER TABLE registros RENAME TO registros_fora`)
	lerCorpo(t, c.pedirResumo(t, &saida, c.Responsavel, "?dia=2026-12-22"), http.StatusInternalServerError)

	if !strings.Contains(saida.String(), "erro_interno") {
		t.Fatalf("o log não tem a falha: %s", saida.String())
	}
	for _, proibido := range []string{"almoco", "metade", "devagar", "fictício", "enjoo", "segredo", c.Paciente.String(), "Cuidadora"} {
		if strings.Contains(saida.String(), proibido) {
			t.Errorf("o log traz %q", proibido)
		}
	}
}
