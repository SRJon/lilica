// Package relato monta o esquema `Registro` do contrato. A linha do tempo, a
// dose e o resumo do turno mostram o mesmo registro, cada um com a sua consulta.
package relato

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/repository"
)

// Registro é o esquema `Registro` do contrato.
type Registro struct {
	ID           uuid.UUID       `json:"id"`
	Tipo         string          `json:"tipo"`
	Autor        Pessoa          `json:"autor"`
	OcorridoEm   time.Time       `json:"ocorrido_em"`
	GravadoEm    time.Time       `json:"gravado_em"`
	Dia          string          `json:"dia"`
	Dados        json.RawMessage `json:"dados"`
	Dose         *Dose           `json:"dose"`
	Texto        string          `json:"texto"`
	Importante   bool            `json:"importante"`
	Divergente   bool            `json:"divergente"`
	ForaDoLimite bool            `json:"fora_do_limite"`
	Conflito     *Conflito       `json:"conflito"`
	Anulacao     *Anulacao       `json:"anulacao"`
}

// Pessoa é a autoria como o contrato mostra.
type Pessoa struct {
	ID   uuid.UUID `json:"id"`
	Nome string    `json:"nome"`
}

// Dose é o esquema `DoseRegistrada` do contrato.
type Dose struct {
	PrescricaoID   *uuid.UUID       `json:"prescricao_id"`
	RemedioID      *uuid.UUID       `json:"remedio_id"`
	RemedioNome    *string          `json:"remedio_nome"`
	Unidade        *string          `json:"unidade"`
	PrevistaPara   *time.Time       `json:"prevista_para"`
	Resultado      *string          `json:"resultado"`
	Quantidade     *decimal.Decimal `json:"quantidade"`
	Motivo         string           `json:"motivo"`
	LocalAplicacao *string          `json:"local_aplicacao"`
}

type Conflito struct {
	Com          uuid.UUID  `json:"com"`
	Resolucao    *string    `json:"resolucao"`
	ResolvidoPor *Pessoa    `json:"resolvido_por"`
	ResolvidoEm  *time.Time `json:"resolvido_em"`
}

type Anulacao struct {
	Autor     Pessoa    `json:"autor"`
	AnuladoEm time.Time `json:"anulado_em"`
	Motivo    string    `json:"motivo"`
}

// Nomes traz o que não está na linha do registro. Nulo é o que não se aplica.
type Nomes struct {
	Autor                    string
	Remedio, Unidade         *string
	ResolvidoPor, AnuladoPor *string
	// Divergente diz que outro relato da mesma refeição a contradiz (RF-24).
	Divergente bool
}

// Montar junta a linha gravada com os nomes que a consulta de quem chama trouxe.
func Montar(r repository.Registro, n Nomes) Registro {
	saida := Registro{
		ID: r.ID, Tipo: r.Tipo, Autor: Pessoa{ID: r.AutorID, Nome: n.Autor},
		OcorridoEm: r.OcorridoEm.UTC(), GravadoEm: r.GravadoEm.UTC(), Dia: r.Dia.Format(time.DateOnly),
		Dados: r.Dados, Texto: r.Texto, Importante: r.Importante,
		Divergente: n.Divergente, ForaDoLimite: r.ForaDoLimite,
	}
	if r.Tipo == "dose" {
		saida.Dados = nil
		saida.Dose = &Dose{
			PrescricaoID: r.PrescricaoID, RemedioID: r.RemedioID, RemedioNome: n.Remedio, Unidade: n.Unidade,
			PrevistaPara: emUTC(r.PrevistaPara), Resultado: r.Resultado, Quantidade: r.Quantidade,
			Motivo: r.Motivo, LocalAplicacao: r.LocalAplicacao,
		}
	}
	if r.ConflitoCom != nil {
		saida.Conflito = &Conflito{
			Com: *r.ConflitoCom, Resolucao: r.ConflitoResolucao, ResolvidoEm: emUTC(r.ConflitoResolvidoEm),
			ResolvidoPor: pessoa(r.ConflitoResolvidoPor, n.ResolvidoPor),
		}
	}
	// O banco exige os três campos da anulação juntos.
	if autor := pessoa(r.AnuladoPor, n.AnuladoPor); autor != nil {
		saida.Anulacao = &Anulacao{Autor: *autor, AnuladoEm: r.AnuladoEm.UTC(), Motivo: *r.AnuladoMotivo}
	}
	return saida
}

func pessoa(id *uuid.UUID, nome *string) *Pessoa {
	if id == nil || nome == nil {
		return nil
	}
	return &Pessoa{ID: *id, Nome: *nome}
}

func emUTC(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	utc := t.UTC()
	return &utc
}
