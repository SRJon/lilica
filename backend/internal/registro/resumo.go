package registro

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/dose"
	"github.com/SRJon/lilica/backend/internal/repository"
)

// refeicoesDoDia são as refeições do contrato, na ordem do dia.
var refeicoesDoDia = []string{"cafe", "lanche_manha", "almoco", "lanche_tarde", "jantar", "ceia"}

// Resumo é o esquema `ResumoDoDia` do contrato. Ele só copia e conta: nada aqui
// conclui algo sobre a saúde da pessoa.
type Resumo struct {
	Dia         string             `json:"dia"`
	Importantes []Registro         `json:"importantes"`
	Refeicoes   []RefeicaoDoResumo `json:"refeicoes"`
	Diarios     []Registro         `json:"diarios"`
	Doses       ContagemDeDoses    `json:"doses"`
	LiquidoMl   int                `json:"liquido_ml"`
}

// RefeicaoDoResumo junta todos os relatos válidos de uma refeição (RF-24).
type RefeicaoDoResumo struct {
	Refeicao   string     `json:"refeicao"`
	Divergente bool       `json:"divergente"`
	Registros  []Registro `json:"registros"`
}

// ContagemDeDoses conta as doses com horário do dia. EmConflito conta os
// conflitos ainda abertos.
type ContagemDeDoses struct {
	Previstas  int `json:"previstas"`
	Dadas      int `json:"dadas"`
	Recusadas  int `json:"recusadas"`
	NaoDadas   int `json:"nao_dadas"`
	Atrasadas  int `json:"atrasadas"`
	EmConflito int `json:"em_conflito"`
}

// ResumirDia resume uma data civil do paciente. Registro anulado fica fora. As
// listas vão do mais novo para o mais antigo, como na linha do tempo.
func ResumirDia(ctx context.Context, tx pgx.Tx, m acesso.Membro, dia, agora time.Time) (Resumo, error) {
	doses, err := dose.DoDia(ctx, tx, m, dia, agora)
	if err != nil {
		return Resumo{}, err
	}
	r := Resumo{Dia: dia.Format(time.DateOnly), Importantes: []Registro{}, Refeicoes: []RefeicaoDoResumo{}, Diarios: []Registro{}}
	if r.Doses, err = contarDoses(doses, agora); err != nil {
		return Resumo{}, err
	}
	registros, err := registrosDoDia(ctx, tx, m, dia)
	if err != nil {
		return Resumo{}, err
	}
	porRefeicao := map[string][]Registro{}
	for _, reg := range registros {
		if reg.Anulacao != nil {
			continue
		}
		switch reg.Tipo {
		case "ocorrencia":
			if reg.Importante {
				r.Importantes = append(r.Importantes, reg)
			}
		case "diario":
			r.Diarios = append(r.Diarios, reg)
		case "refeicao", "liquido":
			var dados struct {
				Refeicao string `json:"refeicao"`
				Ml       int    `json:"ml"`
			}
			if err := json.Unmarshal(reg.Dados, &dados); err != nil {
				return Resumo{}, fmt.Errorf("ler os dados do registro: %w", err)
			}
			r.LiquidoMl += dados.Ml
			if reg.Tipo == "refeicao" {
				porRefeicao[dados.Refeicao] = append(porRefeicao[dados.Refeicao], reg)
			}
		}
	}
	if r.Refeicoes, err = juntarRefeicoes(porRefeicao); err != nil {
		return Resumo{}, err
	}
	return r, nil
}

// registrosDoDia lê o dia inteiro, sem página: um corte aqui esconderia relato.
func registrosDoDia(ctx context.Context, tx pgx.Tx, m acesso.Membro, dia time.Time) ([]Registro, error) {
	posicoes, err := repository.New(tx).LinhaPagina(ctx, repository.LinhaPaginaParams{PacienteID: m.Paciente, Dia: &dia, Limite: math.MaxInt32})
	if err != nil {
		return nil, fmt.Errorf("ler os registros do dia: %w", err)
	}
	ids := make([]uuid.UUID, 0, len(posicoes))
	for _, p := range posicoes {
		ids = append(ids, p.ID)
	}
	return lerRegistros(ctx, tx, m, ids...)
}

// juntarRefeicoes põe as refeições na ordem do dia. Refeição desconhecida é erro:
// ignorada, ela sumiria do resumo.
func juntarRefeicoes(porRefeicao map[string][]Registro) ([]RefeicaoDoResumo, error) {
	refeicoes := []RefeicaoDoResumo{}
	for _, nome := range refeicoesDoDia {
		if relatos := porRefeicao[nome]; len(relatos) > 0 {
			divergente := slices.ContainsFunc(relatos, func(r Registro) bool { return r.Divergente })
			refeicoes = append(refeicoes, RefeicaoDoResumo{Refeicao: nome, Divergente: divergente, Registros: relatos})
		}
	}
	if len(refeicoes) != len(porRefeicao) {
		return nil, errors.New("juntar as refeições: refeição desconhecida")
	}
	return refeicoes, nil
}

// contarDoses usa a situação que a tela Hoje mostra. A pendente entra só em
// Previstas. Situação desconhecida é erro: ignorada, ela esconderia um atraso.
func contarDoses(doses []dose.DoseDoDia, agora time.Time) (ContagemDeDoses, error) {
	c := ContagemDeDoses{Previstas: len(doses)}
	for _, d := range doses {
		switch d.Situacao {
		case dose.Dada:
			c.Dadas++
		case dose.Recusada:
			c.Recusadas++
		case dose.NaoDada:
			c.NaoDadas++
		case dose.Atrasada:
			c.Atrasadas++
		case dose.ConferirAntes:
			// O contrato não tem contagem própria. Depois da hora, ela também atrasou.
			if agora.After(d.PrevistaPara) {
				c.Atrasadas++
			}
		case dose.Pendente:
		default:
			return ContagemDeDoses{}, fmt.Errorf("contar as doses: situação desconhecida %q", d.Situacao)
		}
		for _, relato := range d.Relatos {
			if r := relato.Registro; r.ConflitoCom != nil && r.ConflitoResolucao == nil && r.AnuladoEm == nil {
				c.EmConflito++
			}
		}
	}
	return c, nil
}
