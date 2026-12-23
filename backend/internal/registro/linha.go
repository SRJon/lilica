package registro

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/relato"
	"github.com/SRJon/lilica/backend/internal/repository"
)

const porPagina = 50

// Filtro é a consulta como o cliente enviou. Campo vazio não filtra, e os
// preenchidos combinam. Linha valida todos.
type Filtro struct {
	Dia      string // AAAA-MM-DD, no fuso do paciente
	Tipo     string
	Refeicao string
	Cursor   string // o ProximoCursor da página anterior
}

// Pagina é o esquema `PaginaDeRegistros` do contrato.
type Pagina struct {
	Itens         []Registro `json:"itens"`
	ProximoCursor *string    `json:"proximo_cursor"`
}

// Os esquemas do contrato moram em relato, que a dose e o plantão também usam.
type (
	Registro = relato.Registro
	Pessoa   = relato.Pessoa
	Anulacao = relato.Anulacao
)

// Linha devolve uma página da linha do tempo, da mais nova para a mais antiga.
// Relatos diferentes da mesma refeição saem todos, com a marca de divergência:
// quem lê decide, e o servidor não escolhe o certo (RF-24). O anulado também
// sai, com autor e motivo (RF-04).
func Linha(ctx context.Context, tx pgx.Tx, m acesso.Membro, f Filtro) (Pagina, error) {
	busca, err := f.validar()
	if err != nil {
		return Pagina{}, err
	}
	busca.PacienteID = m.Paciente
	busca.Limite = porPagina + 1 // o registro a mais diz se há outra página
	posicoes, err := repository.New(tx).LinhaPagina(ctx, busca)
	if err != nil {
		return Pagina{}, fmt.Errorf("ler a página da linha do tempo: %w", err)
	}
	var pagina Pagina
	if len(posicoes) > porPagina {
		posicoes = posicoes[:porPagina]
		cursor := montarCursor(posicoes[porPagina-1])
		pagina.ProximoCursor = &cursor
	}
	ids := make([]uuid.UUID, 0, len(posicoes))
	for _, p := range posicoes {
		ids = append(ids, p.ID)
	}
	pagina.Itens, err = lerRegistros(ctx, tx, m, ids...)
	return pagina, err
}

// lerRegistros monta os registros do paciente com estes ids, na ordem da linha
// do tempo. Id de outro paciente fica de fora.
func lerRegistros(ctx context.Context, tx pgx.Tx, m acesso.Membro, ids ...uuid.UUID) ([]Registro, error) {
	linhas, err := repository.New(tx).LinhaRegistros(ctx, repository.LinhaRegistrosParams{PacienteID: m.Paciente, Ids: ids})
	if err != nil {
		return nil, fmt.Errorf("ler os registros: %w", err)
	}
	itens := make([]Registro, 0, len(linhas))
	for _, linha := range linhas {
		itens = append(itens, relato.Montar(linha.Registro, relato.Nomes{
			Autor: linha.AutorNome, Remedio: linha.RemedioNome, Unidade: linha.Unidade,
			ResolvidoPor: linha.ResolvidoPorNome, AnuladoPor: linha.AnuladoPorNome, Divergente: linha.Divergente,
		}))
	}
	return itens, nil
}

// validar converte a consulta. O erro leva só o nome do campo.
func (f Filtro) validar() (repository.LinhaPaginaParams, error) {
	var p repository.LinhaPaginaParams
	if f.Dia != "" {
		dia, err := time.Parse(time.DateOnly, f.Dia)
		if err != nil {
			return p, campoInvalido("dia")
		}
		p.Dia = &dia
	}
	if f.Tipo != "" {
		if _, ok := regras[f.Tipo]; !ok && f.Tipo != tipoDose {
			return p, campoInvalido("tipo")
		}
		p.Tipo = &f.Tipo
	}
	if f.Refeicao != "" {
		if err := enumerado("refeicao", &f.Refeicao, "cafe", "lanche_manha", "almoco", "lanche_tarde", "jantar", "ceia"); err != nil {
			return p, err
		}
		p.Refeicao = &f.Refeicao
	}
	if f.Cursor != "" {
		quando, id, ok := lerCursor(f.Cursor)
		if !ok {
			return p, campoInvalido("cursor")
		}
		p.AteOcorridoEm, p.AteID = &quando, &id
	}
	return p, nil
}

const tamanhoCursor = 8 + 16

// montarCursor guarda a posição do último registro da página: ocorrido_em em
// microssegundos, a precisão do banco, e o id. Não leva o paciente, porque a
// consulta sempre filtra pelo paciente da sessão.
func montarCursor(p repository.LinhaPaginaRow) string {
	b := binary.BigEndian.AppendUint64(make([]byte, 0, tamanhoCursor), uint64(p.OcorridoEm.UnixMicro()))
	return base64.RawURLEncoding.EncodeToString(append(b, p.ID[:]...))
}

// lerCursor só aceita a forma que montarCursor escreve. O decodificador ignora
// quebra de linha, por isso a comparação com o texto recodificado. Ano fora de 0
// a 9999 não sai em JSON, e o extremo faria o PostgreSQL falhar com 500.
func lerCursor(s string) (time.Time, uuid.UUID, bool) {
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || len(b) != tamanhoCursor || base64.RawURLEncoding.EncodeToString(b) != s {
		return time.Time{}, uuid.Nil, false
	}
	quando := time.UnixMicro(int64(binary.BigEndian.Uint64(b))).UTC()
	if quando.Year() < 0 || quando.Year() > 9999 {
		return time.Time{}, uuid.Nil, false
	}
	return quando, uuid.UUID(b[8:]), true
}
