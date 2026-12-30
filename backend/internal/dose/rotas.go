package dose

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	contrato "github.com/SRJon/lilica/backend/internal/relato"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// Rotas lista as rotas de dose e de conflito. Resolver confere o plantão da cuidadora.
func Rotas(pool *pgxpool.Pool) []web.Rota {
	const base = "/api/pacientes/{paciente}/doses"
	papeis := []string{"responsavel", "cuidadora"}
	return []web.Rota{
		{Metodo: http.MethodGet, Padrao: base, Papeis: papeis, Handler: getDoses(pool)},
		{Metodo: http.MethodPost, Padrao: base, Papeis: papeis, Handler: postDose(pool)},
		{Metodo: http.MethodPost, Padrao: base + "/{registro}/resolver", Papeis: papeis, Handler: postResolver(pool)},
	}
}

func getDoses(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		ctx, membro, agora := r.Context(), acesso.Atual(r.Context()), time.Now()
		dia, err := lerDia(r.URL.RawQuery, membro.Fuso, agora)
		if err != nil {
			return err
		}
		var comHorario []DoseDoDia
		var avulsas []DoseSeNecessario
		err = banco.EmTransacao(ctx, pool, func(tx pgx.Tx) (err error) {
			if comHorario, err = DoDia(ctx, tx, membro, dia, agora); err != nil {
				return err
			}
			avulsas, err = SeNecessario(ctx, tx, membro, dia, agora)
			return err
		})
		if err != nil {
			return err
		}
		return web.Responder(w, http.StatusOK, montarDia(dia, comHorario, avulsas))
	}
}

// lerDia devolve hoje sem o parâmetro. Recusa parâmetro desconhecido, vazio ou
// repetido: ignorar um nome errado mostraria as doses de hoje como as do dia pedido.
func lerDia(consulta string, fuso *time.Location, agora time.Time) (time.Time, error) {
	valores, err := url.ParseQuery(consulta)
	if err != nil {
		return time.Time{}, campoInvalido("consulta")
	}
	for _, nome := range slices.Sorted(maps.Keys(valores)) {
		if nome != "dia" {
			return time.Time{}, campoInvalido(nome)
		}
	}
	if len(valores) == 0 {
		return diaCivil(agora, fuso), nil
	}
	dia, err := time.Parse(time.DateOnly, valores.Get("dia"))
	// A hora fora dos anos 1 a 9999 não sai em JSON, e o fuso ainda soma horas ao dia.
	if err != nil || len(valores["dia"]) != 1 || dia.Year() < 1 || dia.AddDate(0, 0, 1).Year() > 9999 {
		return time.Time{}, campoInvalido("dia")
	}
	return dia, nil
}

// envioDeDose é o esquema `EnvioDeDose` do contrato.
type envioDeDose struct {
	ID             uuid.UUID        `json:"id"`
	PrescricaoID   uuid.UUID        `json:"prescricao_id"`
	PrevistaPara   *time.Time       `json:"prevista_para"`
	OcorridoEm     time.Time        `json:"ocorrido_em"`
	Resultado      string           `json:"resultado"`
	Motivo         string           `json:"motivo"`
	Quantidade     *decimal.Decimal `json:"quantidade"`
	LocalAplicacao string           `json:"local_aplicacao"`
	Texto          string           `json:"texto"`
	Origem         string           `json:"origem"`
	Confirmacoes   []string         `json:"confirmacoes"`
	AMaisDe        []uuid.UUID      `json:"a_mais_de"`
}

func postDose(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		var e envioDeDose
		if err := web.LerJSON(r, &e); err != nil {
			return err
		}
		if e.Confirmacoes == nil {
			return campoInvalido("confirmacoes")
		}
		membro := acesso.Atual(r.Context())
		gravado, err := Registrar(r.Context(), pool, membro, Entrada{
			ID: e.ID, Prescricao: e.PrescricaoID, PrevistaPara: e.PrevistaPara, OcorridoEm: e.OcorridoEm,
			Resultado: e.Resultado, Origem: e.Origem, Motivo: e.Motivo, Local: e.LocalAplicacao, Texto: e.Texto,
			Quantidade: e.Quantidade, Confirmacoes: e.Confirmacoes, AMaisDe: e.AMaisDe,
		}, time.Now())
		if err != nil {
			return err
		}
		status := http.StatusOK
		if gravado.Novo {
			status = http.StatusCreated
		}
		return responderRelato(r.Context(), w, pool, membro, gravado.Registro, status)
	}
}

type respostaDeConflito struct {
	Resposta string `json:"resposta"`
}

func postResolver(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		id, err := uuid.Parse(r.PathValue("registro"))
		if err != nil {
			return naoEncontrado()
		}
		var pedido respostaDeConflito
		if err := web.LerJSON(r, &pedido); err != nil {
			return err
		}
		membro := acesso.Atual(r.Context())
		if err := Resolver(r.Context(), pool, membro, id, pedido.Resposta, time.Now()); err != nil {
			return err
		}
		return responderRelato(r.Context(), w, pool, membro, id, http.StatusOK)
	}
}

// responderRelato relê o relato já gravado, com o nome de quem gravou e resolveu.
func responderRelato(ctx context.Context, w http.ResponseWriter, pool *pgxpool.Pool, m acesso.Membro, id uuid.UUID, status int) error {
	l, err := repository.New(pool).DoseRegistroLer(ctx, repository.DoseRegistroLerParams{PacienteID: m.Paciente, ID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return naoEncontrado()
	}
	if err != nil {
		return fmt.Errorf("ler o relato da dose: %w", err)
	}
	relato := Relato{Registro: l.Registro, AutorNome: l.AutorNome, ResolvidoPorNome: l.ResolvidoPorNome, AnuladoPorNome: l.AnuladoPorNome}
	return web.Responder(w, status, montarRelato(relato, l.RemedioNome, l.Unidade))
}

// Os tipos abaixo são os esquemas do contrato, com os mesmos nomes de campo.

type diaJSON struct {
	Dia          string       `json:"dia"`
	Doses        []DoseJSON   `json:"doses"`
	SeNecessario []avulsaJSON `json:"se_necessario"`
}

// DoseJSON é o esquema `DoseDoDia` do contrato. A ficha do remédio também o usa.
type DoseJSON struct {
	PrescricaoID uuid.UUID           `json:"prescricao_id"`
	RemedioID    uuid.UUID           `json:"remedio_id"`
	RemedioNome  string              `json:"remedio_nome"`
	Unidade      string              `json:"unidade"`
	Via          string              `json:"via"`
	Tipo         string              `json:"tipo"`
	Quantidade   *decimal.Decimal    `json:"quantidade"`
	Orientacao   string              `json:"orientacao"`
	PrevistaPara time.Time           `json:"prevista_para"`
	Situacao     string              `json:"situacao"`
	ConferirPor  *string             `json:"conferir_por"`
	UltimoLocal  *localJSON          `json:"ultimo_local"`
	Registros    []contrato.Registro `json:"registros"`
}

type avulsaJSON struct {
	PrescricaoID       uuid.UUID       `json:"prescricao_id"`
	RemedioID          uuid.UUID       `json:"remedio_id"`
	RemedioNome        string          `json:"remedio_nome"`
	Unidade            string          `json:"unidade"`
	Via                string          `json:"via"`
	Quantidade         decimal.Decimal `json:"quantidade"`
	Orientacao         string          `json:"orientacao"`
	IntervaloMinimoMin int32           `json:"intervalo_minimo_min"`
	MaximoDia          int32           `json:"maximo_dia"`
	UltimoLocal        *localJSON      `json:"ultimo_local"`
	UltimaDose         *ultimaJSON     `json:"ultima_dose"`
}

type localJSON struct {
	LocalAplicacao string    `json:"local_aplicacao"`
	OcorridoEm     time.Time `json:"ocorrido_em"`
}

type ultimaJSON struct {
	RegistroID uuid.UUID       `json:"registro_id"`
	Autor      contrato.Pessoa `json:"autor"`
	OcorridoEm time.Time       `json:"ocorrido_em"`
}

func montarDia(dia time.Time, comHorario []DoseDoDia, avulsas []DoseSeNecessario) diaJSON {
	saida := diaJSON{
		Dia: dia.Format(time.DateOnly), Doses: make([]DoseJSON, 0, len(comHorario)), SeNecessario: make([]avulsaJSON, 0, len(avulsas)),
	}
	for _, d := range comHorario {
		saida.Doses = append(saida.Doses, montarDose(d))
	}
	for _, d := range avulsas {
		avulsa := avulsaJSON{
			PrescricaoID: d.Prescricao, RemedioID: d.Remedio, RemedioNome: d.RemedioNome, Unidade: d.Unidade, Via: d.Via,
			Quantidade: d.Quantidade, Orientacao: d.Orientacao, IntervaloMinimoMin: d.IntervaloMinimoMin, MaximoDia: d.MaximoDia,
			UltimoLocal: montarLocal(d.UltimoLocal),
		}
		if u := d.UltimaDose; u != nil {
			avulsa.UltimaDose = &ultimaJSON{RegistroID: u.Registro, Autor: contrato.Pessoa{ID: u.Autor, Nome: u.AutorNome}, OcorridoEm: u.OcorridoEm.UTC()}
		}
		saida.SeNecessario = append(saida.SeNecessario, avulsa)
	}
	return saida
}

func montarDose(d DoseDoDia) DoseJSON {
	registros := make([]contrato.Registro, 0, len(d.Relatos))
	for _, r := range d.Relatos {
		registros = append(registros, montarRelato(r, d.RemedioNome, d.Unidade))
	}
	saida := DoseJSON{
		PrescricaoID: d.Prescricao, RemedioID: d.Remedio, RemedioNome: d.RemedioNome, Unidade: d.Unidade, Via: d.Via,
		Tipo: string(d.Tipo), Quantidade: d.Quantidade, Orientacao: d.Orientacao, PrevistaPara: d.PrevistaPara.UTC(),
		Situacao: d.Situacao, UltimoLocal: montarLocal(d.UltimoLocal), Registros: registros,
	}
	if d.ConferirPor != "" {
		saida.ConferirPor = &d.ConferirPor
	}
	return saida
}

func montarLocal(u *UltimoLocal) *localJSON {
	if u == nil {
		return nil
	}
	return &localJSON{LocalAplicacao: u.Local, OcorridoEm: u.OcorridoEm.UTC()}
}

func montarRelato(l Relato, remedio, unidade string) contrato.Registro {
	return contrato.Montar(l.Registro, contrato.Nomes{
		Autor: l.AutorNome, Remedio: &remedio, Unidade: &unidade, ResolvidoPor: l.ResolvidoPorNome, AnuladoPor: l.AnuladoPorNome,
	})
}
