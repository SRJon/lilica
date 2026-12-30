package remedio

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/dose"
	"github.com/SRJon/lilica/backend/internal/parada"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// Rotas lista as rotas de cadastro, lista, ficha e alteração de remédio, e as de parar e desfazer a parada.
func Rotas(pool *pgxpool.Pool) []web.Rota {
	const base = "/api/pacientes/{paciente}/remedios"
	papeis := []string{"responsavel", "cuidadora"}
	return []web.Rota{
		{Metodo: http.MethodGet, Padrao: base, Papeis: papeis, Handler: getLista(pool)},
		{Metodo: http.MethodPost, Padrao: base, Papeis: papeis, Handler: postRemedio(pool)},
		{Metodo: http.MethodGet, Padrao: base + "/{remedio}", Papeis: papeis, Handler: getFicha(pool)},
		{Metodo: http.MethodPut, Padrao: base + "/{remedio}", Papeis: papeis, Handler: putRemedio(pool)},
		{Metodo: http.MethodPost, Padrao: base + "/{remedio}/paradas", Papeis: papeis, Handler: postParada(pool)},
		{Metodo: http.MethodPost, Padrao: base + "/{remedio}/paradas/{parada}/desfazer", Papeis: papeis, Handler: postDesfazer(pool)},
	}
}

// campos é o que o cadastro e a alteração têm em comum. O ponteiro nulo marca o
// campo obrigatório que não veio.
type campos struct {
	Nome               *string          `json:"nome"`
	Unidade            *string          `json:"unidade"`
	Via                *string          `json:"via"`
	Rendimento         *decimal.Decimal `json:"rendimento"`
	ValidadeAbertoDias inteiro          `json:"validade_aberto_dias"`
	ExigeReceita       *bool            `json:"exige_receita"`
	PrazoAvisoDias     inteiro          `json:"prazo_aviso_dias"`
	SaldoMinimoDoses   inteiro          `json:"saldo_minimo_doses"`
}

// inteiro separa a chave ausente do `null`.
type inteiro struct {
	informado bool
	valor     *int32
}

func (i *inteiro) UnmarshalJSON(b []byte) error {
	i.informado = true
	return json.Unmarshal(b, &i.valor)
}

type novoRemedio struct {
	ID uuid.UUID `json:"id"`
	campos
}

type remedioAlterado struct {
	Motivo string `json:"motivo"`
	campos
}

// cadastro são os campos que a pessoa preenche. O histórico guarda só estes:
// saldo e previsão mudam sozinhos.
type cadastro struct {
	ID                 uuid.UUID       `json:"id"`
	Nome               string          `json:"nome"`
	Unidade            string          `json:"unidade"`
	Via                string          `json:"via"`
	Rendimento         decimal.Decimal `json:"rendimento"`
	ValidadeAbertoDias *int32          `json:"validade_aberto_dias"`
	ExigeReceita       bool            `json:"exige_receita"`
	PrazoAvisoDias     int32           `json:"prazo_aviso_dias"`
	SaldoMinimoDoses   *int32          `json:"saldo_minimo_doses"`
}

// item é o esquema `Remedio` do contrato.
type item struct {
	cadastro
	Saldo          decimal.Decimal `json:"saldo"`
	DiasRestantes  *int            `json:"dias_restantes"`
	DosesRestantes *int            `json:"doses_restantes"`
	Baixo          bool            `json:"baixo"`
}

// lista é o esquema `ListaDeRemedios` do contrato. Itens são só os em uso.
type lista struct {
	Itens   []item          `json:"itens"`
	Parados []remedioParado `json:"parados"`
}

// ficha é o esquema `FichaDoRemedio` do contrato.
type ficha struct {
	item
	DosesAConferir  []doseAConferir `json:"doses_a_conferir"`
	SaldoSeAMais    decimal.Decimal `json:"saldo_se_a_mais"`
	Prescricoes     []prescricao    `json:"prescricoes"`
	EmbalagemAberta *embalagem      `json:"embalagem_aberta"`
	UltimoLocal     *ultimoLocal    `json:"ultimo_local"`
	// Parada é nula no remédio em uso.
	Parada      *paradaDaFicha  `json:"parada"`
	SemRegistro []dose.DoseJSON `json:"sem_registro"`
}

// doseAConferir é o segundo relato que espera resposta. Ele não baixou o estoque.
type doseAConferir struct {
	RegistroID   uuid.UUID `json:"registro_id"`
	PrescricaoID uuid.UUID `json:"prescricao_id"`
	PrevistaPara time.Time `json:"prevista_para"`
}

type pessoa struct {
	ID   uuid.UUID `json:"id"`
	Nome string    `json:"nome"`
}

type embalagem struct {
	ID          uuid.UUID  `json:"id"`
	AbertaEm    time.Time  `json:"aberta_em"`
	VenceEm     *string    `json:"vence_em"`
	EncerradaEm *time.Time `json:"encerrada_em"`
	Autor       pessoa     `json:"autor"`
}

type ultimoLocal struct {
	LocalAplicacao string    `json:"local_aplicacao"`
	OcorridoEm     time.Time `json:"ocorrido_em"`
}

// prescricao é o esquema `Prescricao` do contrato.
type prescricao struct {
	ID                  uuid.UUID        `json:"id"`
	RemedioID           uuid.UUID        `json:"remedio_id"`
	SerieID             uuid.UUID        `json:"serie_id"`
	Tipo                string           `json:"tipo"`
	Quantidade          *decimal.Decimal `json:"quantidade"`
	Horarios            []string         `json:"horarios"`
	HorariosPrimeiroDia []string         `json:"horarios_primeiro_dia"`
	DiasSemana          []int16          `json:"dias_semana"`
	Inicio              string           `json:"inicio"`
	Fim                 *string          `json:"fim"`
	EncerradaEm         *time.Time       `json:"encerrada_em"`
	SubstituidaPor      *uuid.UUID       `json:"substituida_por"`
	IntervaloMinimoMin  *int32           `json:"intervalo_minimo_min"`
	MaximoDia           *int32           `json:"maximo_dia"`
	Orientacao          string           `json:"orientacao"`
	ReferenciaDia       *decimal.Decimal `json:"referencia_dia"`
	TemAnterior         bool             `json:"tem_anterior"`
	Autor               pessoa           `json:"autor"`
}

// prescricaoDe serve à prescrição em vigor e à que a parada encerrou. Só a segunda tem
// `encerrada_em`.
func prescricaoDe(l repository.RemedioPrescricoesRow) prescricao {
	p := l.Prescricao
	var encerrada *time.Time
	if p.EncerradaEm != nil {
		utc := p.EncerradaEm.UTC()
		encerrada = &utc
	}
	return prescricao{
		ID: p.ID, RemedioID: p.RemedioID, SerieID: p.SerieID, Tipo: p.Tipo, Quantidade: p.Quantidade,
		Horarios: p.Horarios, HorariosPrimeiroDia: p.HorariosPrimeiroDia, DiasSemana: p.DiasSemana,
		Inicio: p.Inicio.Format(time.DateOnly), Fim: data(p.Fim), EncerradaEm: encerrada, SubstituidaPor: p.SubstituidaPor,
		IntervaloMinimoMin: p.IntervaloMinimoMin, MaximoDia: p.MaximoDia, Orientacao: p.Orientacao,
		ReferenciaDia: p.ReferenciaDia, TemAnterior: l.TemAnterior, Autor: pessoa{ID: p.AutorID, Nome: l.AutorNome},
	}
}

func data(d *time.Time) *string {
	if d == nil {
		return nil
	}
	texto := d.Format(time.DateOnly)
	return &texto
}

func getLista(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		var resposta lista
		err := banco.EmTransacao(r.Context(), pool, func(tx pgx.Tx) (err error) {
			membro := acesso.Atual(r.Context())
			if resposta.Itens, err = listar(r.Context(), tx, membro, time.Now()); err != nil {
				return err
			}
			resposta.Parados, err = listarParados(r.Context(), tx, membro)
			return err
		})
		if err != nil {
			return err
		}
		return web.Responder(w, http.StatusOK, resposta)
	}
}

func postRemedio(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		var entrada novoRemedio
		if err := web.LerJSON(r, &entrada); err != nil {
			return err
		}
		if entrada.ID == uuid.Nil {
			return invalido("id")
		}
		c, err := entrada.validar()
		if err != nil {
			return err
		}
		c.ID = entrada.ID

		return responderFicha(w, r, pool, func(tx pgx.Tx, m acesso.Membro, _ time.Time) (repository.Remedio, int, error) {
			gravado, criado, err := cadastrar(r.Context(), tx, m, c)
			if criado {
				return gravado, http.StatusCreated, err
			}
			return gravado, http.StatusOK, err
		})
	}
}

func getFicha(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		id, err := uuid.Parse(r.PathValue("remedio"))
		if err != nil {
			return naoEncontrado()
		}
		return responderFicha(w, r, pool, func(tx pgx.Tx, m acesso.Membro, _ time.Time) (repository.Remedio, int, error) {
			lido, err := ler(r.Context(), tx, m, id)
			return lido, http.StatusOK, err
		})
	}
}

func putRemedio(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		id, err := uuid.Parse(r.PathValue("remedio"))
		if err != nil {
			return naoEncontrado()
		}
		var entrada remedioAlterado
		if err := web.LerJSON(r, &entrada); err != nil {
			return err
		}
		c, err := entrada.validarTroca()
		if err != nil {
			return err
		}
		return responderFicha(w, r, pool, func(tx pgx.Tx, m acesso.Membro, agora time.Time) (repository.Remedio, int, error) {
			alterado, err := alterar(r.Context(), tx, m, id, c, entrada.Motivo, agora)
			return alterado, http.StatusOK, err
		})
	}
}

func postParada(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		id, err := uuid.Parse(r.PathValue("remedio"))
		if err != nil {
			return naoEncontrado()
		}
		var entrada novaParada
		if err := web.LerJSON(r, &entrada); err != nil {
			return err
		}
		if entrada.ID == uuid.Nil {
			return invalido("id")
		}
		pedido := parada.Pedido{ID: entrada.ID, Remedio: id, Motivo: entrada.Motivo}
		return responderFicha(w, r, pool, func(tx pgx.Tx, m acesso.Membro, _ time.Time) (repository.Remedio, int, error) {
			parado, nova, err := parar(r.Context(), tx, m, pedido)
			if nova {
				return parado, http.StatusCreated, err
			}
			return parado, http.StatusOK, err
		})
	}
}

func postDesfazer(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		id, err := uuid.Parse(r.PathValue("remedio"))
		if err != nil {
			return naoEncontrado()
		}
		daParada, err := uuid.Parse(r.PathValue("parada"))
		if err != nil {
			return naoEncontrado()
		}
		var entrada desfazerParada
		if err := web.LerJSON(r, &entrada); err != nil {
			return err
		}
		return responderFicha(w, r, pool, func(tx pgx.Tx, m acesso.Membro, _ time.Time) (repository.Remedio, int, error) {
			desfeito, err := desfazer(r.Context(), tx, m, id, daParada, entrada.ConfirmaNome)
			return desfeito, http.StatusOK, err
		})
	}
}

// acao devolve o remédio que a ficha mostra e o status da resposta.
type acao func(tx pgx.Tx, m acesso.Membro, agora time.Time) (repository.Remedio, int, error)

// responderFicha executa a ação e lê a ficha na mesma transação. A resposta só
// sai depois do COMMIT.
func responderFicha(w http.ResponseWriter, r *http.Request, pool *pgxpool.Pool, executar acao) error {
	membro, agora := acesso.Atual(r.Context()), time.Now()
	var resposta ficha
	var status int
	err := banco.EmTransacao(r.Context(), pool, func(tx pgx.Tx) error {
		remedio, s, err := executar(tx, membro, agora)
		if err != nil {
			return err
		}
		status = s
		resposta, err = montarFicha(r.Context(), tx, membro, remedio, agora)
		return err
	})
	if err != nil {
		return err
	}
	return web.Responder(w, status, resposta)
}
