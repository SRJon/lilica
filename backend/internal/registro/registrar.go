package registro

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	maxTexto       = 2000
	tipoImportante = "ocorrencia"
)

// validarEntrada confere o envelope e, por último, o tipo e os dados.
func validarEntrada(e Entrada, agora time.Time) error {
	if e.ID == uuid.Nil {
		return campoInvalido("id")
	}
	if !web.HoraDeFato(e.OcorridoEm, agora) {
		return campoInvalido("ocorrido_em")
	}
	if utf8.RuneCountInString(e.Texto) > maxTexto || strings.ContainsRune(e.Texto, 0) {
		return campoInvalido("texto")
	}
	if e.Importante && e.Tipo != tipoImportante {
		return campoInvalido("importante")
	}
	return Validar(e.Tipo, e.Dados)
}

// Registrar grava o registro com o dia no fuso do paciente. Ocorrência
// importante avisa o responsável, na mesma transação. Repetir o mesmo envio
// devolve o gravado com criado falso (RF-07).
func Registrar(ctx context.Context, pool *pgxpool.Pool, m acesso.Membro, e Entrada, agora time.Time) (uuid.UUID, bool, error) {
	if err := validarEntrada(e, agora); err != nil {
		return uuid.Nil, false, err
	}
	if m.Fuso == nil {
		return uuid.Nil, false, errors.New("registro: membro sem fuso")
	}
	dia := agenda.Dia(e.OcorridoEm, m.Fuso)

	var id uuid.UUID
	criado := false
	err := banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error {
		q := repository.New(tx)
		_, err := q.RegistroInserir(ctx, repository.RegistroInserirParams{
			ID:         e.ID,
			PacienteID: m.Paciente,
			Tipo:       e.Tipo,
			AutorID:    m.Usuario,
			OcorridoEm: e.OcorridoEm,
			Dia:        dia,
			Texto:      e.Texto,
			Dados:      e.Dados,
			Importante: e.Importante,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			id = e.ID
			return conferirRepetido(ctx, q, m, e)
		}
		if err != nil {
			return err
		}
		id = e.ID
		criado = true
		if !e.Importante {
			return nil
		}
		return aviso.Enfileirar(ctx, tx, aviso.Aviso{
			Paciente: m.Paciente,
			Tipo:     push.TipoOcorrenciaImportante,
			Assunto:  e.ID.String(),
			Para:     aviso.Responsaveis,
			Exceto:   m.Usuario,
		})
	})
	if err != nil {
		return uuid.Nil, false, err
	}
	return id, criado, nil
}

// conferirRepetido aceita só o mesmo envio de novo. Outro autor, outro paciente ou
// outro conteúdo volta 409: responder 200 faria o app dar por gravada uma correção
// que não está.
func conferirRepetido(ctx context.Context, q *repository.Queries, m acesso.Membro, e Entrada) error {
	mesmo, err := q.RegistroRepetido(ctx, repository.RegistroRepetidoParams{
		ID:         e.ID,
		PacienteID: m.Paciente,
		AutorID:    m.Usuario,
		Tipo:       e.Tipo,
		OcorridoEm: e.OcorridoEm,
		Dados:      e.Dados,
		Texto:      e.Texto,
		Importante: e.Importante,
	})
	if err != nil {
		return err
	}
	if !mesmo {
		return web.Falha(http.StatusConflict, "id_em_uso", "id")
	}
	return nil
}
