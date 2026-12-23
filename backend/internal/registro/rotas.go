package registro

import (
	"context"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/web"
)

// Rotas lista as rotas da linha do tempo, do registro, da anulação e do resumo.
func Rotas(pool *pgxpool.Pool) []web.Rota {
	const paciente = "/api/pacientes/{paciente}"
	const base = paciente + "/registros"
	papeis := []string{"responsavel", "cuidadora"}
	return []web.Rota{
		{Metodo: http.MethodGet, Padrao: base, Papeis: papeis, Handler: getLinha(pool)},
		{Metodo: http.MethodPost, Padrao: base, Papeis: papeis, Handler: postRegistro(pool)},
		{Metodo: http.MethodPost, Padrao: base + "/{registro}/anular", Papeis: papeis, Handler: postAnular(pool)},
		{Metodo: http.MethodGet, Padrao: paciente + "/resumo", Papeis: papeis, Handler: getResumo(pool)},
	}
}

func getResumo(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		membro, agora := acesso.Atual(r.Context()), time.Now()
		consulta := agora.In(membro.Fuso).Format(time.DateOnly) // sem o parâmetro, vale hoje
		if err := lerConsulta(r.URL.RawQuery, map[string]*string{"dia": &consulta}); err != nil {
			return err
		}
		dia, err := time.Parse(time.DateOnly, consulta)
		if err != nil {
			return campoInvalido("dia")
		}
		var resumo Resumo
		err = banco.EmTransacao(r.Context(), pool, func(tx pgx.Tx) (err error) {
			resumo, err = ResumirDia(r.Context(), tx, membro, dia, agora)
			return err
		})
		if err != nil {
			return err
		}
		return web.Responder(w, http.StatusOK, resumo)
	}
}

func getLinha(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		filtro, err := lerFiltro(r.URL.RawQuery)
		if err != nil {
			return err
		}
		var pagina Pagina
		err = banco.EmTransacao(r.Context(), pool, func(tx pgx.Tx) (err error) {
			pagina, err = Linha(r.Context(), tx, acesso.Atual(r.Context()), filtro)
			return err
		})
		if err != nil {
			return err
		}
		return web.Responder(w, http.StatusOK, pagina)
	}
}

func lerFiltro(consulta string) (Filtro, error) {
	var f Filtro
	err := lerConsulta(consulta, map[string]*string{"dia": &f.Dia, "tipo": &f.Tipo, "refeicao": &f.Refeicao, "cursor": &f.Cursor})
	return f, err
}

// lerConsulta recusa parâmetro desconhecido, vazio ou repetido. Ignorar um filtro
// com o nome errado mostraria a lista inteira como se fosse a filtrada.
func lerConsulta(consulta string, campos map[string]*string) error {
	valores, err := url.ParseQuery(consulta)
	if err != nil {
		return campoInvalido("consulta")
	}
	for _, nome := range slices.Sorted(maps.Keys(valores)) {
		campo, ok := campos[nome]
		if !ok || len(valores[nome]) != 1 || valores[nome][0] == "" {
			return campoInvalido(nome)
		}
		*campo = valores[nome][0]
	}
	return nil
}

func postRegistro(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		var entrada Entrada
		if err := web.LerJSON(r, &entrada); err != nil {
			return err
		}
		membro := acesso.Atual(r.Context())
		id, criado, err := Registrar(r.Context(), pool, membro, entrada, time.Now())
		if err != nil {
			return err
		}
		status := http.StatusOK
		if criado {
			status = http.StatusCreated
		}
		return responderRegistro(r.Context(), w, pool, membro, id, status)
	}
}

type pedidoDeAnulacao struct {
	Motivo string `json:"motivo"`
}

func postAnular(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		id, err := uuid.Parse(r.PathValue("registro"))
		if err != nil {
			return naoEncontrado()
		}
		var pedido pedidoDeAnulacao
		if err := web.LerJSON(r, &pedido); err != nil {
			return err
		}
		membro := acesso.Atual(r.Context())
		if err := Anular(r.Context(), pool, membro, id, pedido.Motivo, time.Now()); err != nil {
			return err
		}
		return responderRegistro(r.Context(), w, pool, membro, id, http.StatusOK)
	}
}

// responderRegistro relê o registro depois da gravação: a marca de divergência
// depende dos outros relatos.
func responderRegistro(ctx context.Context, w http.ResponseWriter, pool *pgxpool.Pool, m acesso.Membro, id uuid.UUID, status int) error {
	var lidos []Registro
	err := banco.EmTransacao(ctx, pool, func(tx pgx.Tx) (err error) {
		lidos, err = lerRegistros(ctx, tx, m, id)
		return err
	})
	if err != nil {
		return err
	}
	if len(lidos) == 0 {
		return naoEncontrado()
	}
	return web.Responder(w, status, lidos[0])
}

func naoEncontrado() error { return web.Falha(http.StatusNotFound, "nao_encontrado", "") }
