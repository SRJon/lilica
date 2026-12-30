// Package parada guarda as regras de quem para de usar um remédio e de quem volta.
//
// Os pacotes dose, remedio e prescricao importam este. Ele não importa nenhum dos três.
package parada

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/historico"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const motivoDaVolta = "voltou a ser usado"

// Aberta devolve a parada em curso do remédio, ou nulo se ele está em uso.
func Aberta(ctx context.Context, tx pgx.Tx, paciente, remedio uuid.UUID) (*repository.ParadaAbertaRow, error) {
	l, err := repository.New(tx).ParadaAberta(ctx, repository.ParadaAbertaParams{PacienteID: paciente, RemedioID: remedio})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("ler a parada aberta: %w", err)
	}
	return &l, nil
}

// ParaVoltar devolve a parada que a dose nova encerra. A parada já encerrada, por
// dose nova ou desfeita, volta 409. Chame com o remédio já travado.
func ParaVoltar(ctx context.Context, tx pgx.Tx, m acesso.Membro, remedio, id uuid.UUID) (repository.Parada, error) {
	p, err := ler(ctx, tx, m.Paciente, remedio, id)
	if err != nil {
		return repository.Parada{}, err
	}
	if p.VoltouEm != nil {
		return repository.Parada{}, emUso()
	}
	return p, nil
}

// Volta é o fim de uma parada.
type Volta struct {
	Parada repository.Parada
	// Desfeita devolve as prescrições que a parada encerrou. Falsa é a volta com dose nova.
	Desfeita bool
	// ConfirmaNome diz que a pessoa viu o outro remédio em uso com o mesmo nome.
	ConfirmaNome bool
	Agora        time.Time
}

// Voltar encerra a parada, grava o histórico e avisa a equipe. Chame com o remédio já
// travado, e chame reposicao.Avaliar depois de gravar a dose.
func Voltar(ctx context.Context, tx pgx.Tx, m acesso.Membro, v Volta) error {
	q, p := repository.New(tx), v.Parada
	if !v.ConfirmaNome {
		repetido, err := q.ParadaNomeEmUso(ctx, repository.ParadaNomeEmUsoParams{PacienteID: m.Paciente, RemedioID: p.RemedioID})
		if err != nil {
			return fmt.Errorf("procurar o nome repetido: %w", err)
		}
		if repetido {
			return conflito("nome_repetido")
		}
	}
	n, err := q.ParadaVoltar(ctx, repository.ParadaVoltarParams{
		PacienteID: m.Paciente, RemedioID: p.RemedioID, ID: p.ID, AutorID: m.Usuario, Agora: v.Agora, Desfeita: v.Desfeita,
	})
	if err != nil {
		return fmt.Errorf("encerrar a parada: %w", err)
	}
	if n == 0 {
		return emUso()
	}
	if v.Desfeita {
		_, err := q.ParadaReabrirPrescricoes(ctx, repository.ParadaReabrirPrescricoesParams{
			PacienteID: m.Paciente, RemedioID: p.RemedioID, ParadaID: p.ID,
		})
		if err != nil {
			return fmt.Errorf("reabrir as prescrições: %w", err)
		}
	}
	paradoEm := p.ParadoEm.UTC()
	err = historico.GravarSemAviso(ctx, tx, m, historico.Alteracao{
		Remedio: p.RemedioID, Item: p.RemedioID, Tipo: historico.TipoRemedio, Motivo: motivoDaVolta,
		Antigo: situacao{ParadoEm: &paradoEm}, Novo: situacao{},
	})
	if err != nil {
		return err
	}
	return aviso.Enfileirar(ctx, tx, aviso.Aviso{
		Paciente: m.Paciente, Tipo: push.TipoRemedioVoltou, Assunto: p.ID.String(), Para: aviso.Todos, Exceto: m.Usuario,
	})
}

// situacao é o valor do histórico. Nulo quer dizer em uso.
type situacao struct {
	ParadoEm *time.Time `json:"parado_em"`
}

// ler devolve 404 também para a parada de outro remédio ou de outro paciente.
func ler(ctx context.Context, tx pgx.Tx, paciente, remedio, id uuid.UUID) (repository.Parada, error) {
	l, err := repository.New(tx).ParadaLer(ctx, repository.ParadaLerParams{PacienteID: paciente, RemedioID: remedio, ID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return repository.Parada{}, web.Falha(http.StatusNotFound, "nao_encontrado", "")
	}
	if err != nil {
		return repository.Parada{}, fmt.Errorf("ler a parada: %w", err)
	}
	return l.Parada, nil
}

func emUso() error { return conflito("remedio_em_uso") }

func conflito(codigo string) error { return web.Falha(http.StatusConflict, codigo, "") }
