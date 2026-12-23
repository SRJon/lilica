package push

import (
	"bytes"
	"context"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"

	"golang.org/x/oauth2"
	"golang.org/x/oauth2/google"
	"golang.org/x/oauth2/jwt"
)

const (
	prazoEnvio     = 10 * time.Second
	escopoFCM      = "https://www.googleapis.com/auth/firebase.messaging"
	urlEnvioFCM    = "https://fcm.googleapis.com/v1/projects/%s/messages:send"
	canalAndroid   = "avisos"
	limiteResposta = 64 << 10
)

// ErrCredencialFCM indica que o arquivo de credencial não serve. A mensagem
// é fixa: nunca ecoa o conteúdo lido nem o erro da biblioteca.
var ErrCredencialFCM = errors.New("push: credencial FCM inválida")

var _ Emissor = (*FCM)(nil)

// FCM envia avisos pela API HTTP v1 do Firebase Cloud Messaging. O token de
// acesso é buscado no primeiro envio e reaproveitado até vencer.
type FCM struct {
	projeto string
	cfg     *jwt.Config
	cliente *http.Client
	prazo   time.Duration

	// trava tem capacidade 1: quem envia no canal é o dono da busca do token.
	// Canal e não mutex, para a espera poder sair pelo contexto do envio.
	trava chan struct{}
	token *oauth2.Token
}

// NovoFCM valida o formato da conta de serviço. Não há chamada de rede: uma
// credencial boa com o provedor fora do ar não impede a API de subir.
func NovoFCM(ctx context.Context, credencialJSON []byte, cliente *http.Client) (*FCM, error) {
	var c struct {
		ProjectID string `json:"project_id"`
		TokenURI  string `json:"token_uri"`
	}
	if err := json.Unmarshal(credencialJSON, &c); err != nil || c.ProjectID == "" {
		return nil, ErrCredencialFCM
	}
	if u, err := url.Parse(c.TokenURI); err != nil || u.Scheme != "https" {
		return nil, ErrCredencialFCM
	}
	cfg, err := google.JWTConfigFromJSON(credencialJSON, escopoFCM)
	if err != nil || cfg.Email == "" {
		return nil, ErrCredencialFCM
	}
	if _, err := lerChave(string(cfg.PrivateKey)); err != nil {
		return nil, ErrCredencialFCM
	}
	if cliente == nil {
		cliente = &http.Client{Timeout: prazoEnvio}
	}
	return &FCM{
		projeto: c.ProjectID,
		cfg:     cfg,
		cliente: cliente,
		prazo:   prazoEnvio,
		trava:   make(chan struct{}, 1),
	}, nil
}

// Enviar manda o aviso do tipo dado ao token do aparelho. Devolve
// ErrTokenInvalido quando o provedor recusa o token.
func (f *FCM) Enviar(ctx context.Context, token string, tipo Tipo) error {
	titulo, corpo, ok := TextoDe(tipo)
	if !ok {
		return fmt.Errorf("push: tipo fora da lista: %q", tipo)
	}

	ctx, cancelar := context.WithTimeout(ctx, f.prazo)
	defer cancelar()

	acesso, err := f.acessoAtual(ctx)
	if err != nil {
		return err
	}

	mensagem, err := json.Marshal(map[string]any{
		"message": map[string]any{
			"token":        token,
			"notification": map[string]string{"title": titulo, "body": corpo},
			"data":         map[string]string{"tipo": string(tipo)},
			"android": map[string]any{
				"notification": map[string]string{"channel_id": canalAndroid},
			},
		},
	})
	if err != nil {
		return errors.New("push: mensagem não montou")
	}

	destino := fmt.Sprintf(urlEnvioFCM, url.PathEscape(f.projeto))
	status, resposta, err := f.post(ctx, destino, "application/json", mensagem, "Bearer "+acesso)
	if err != nil {
		return err
	}
	switch {
	case status/100 == 2:
		return nil
	case status == http.StatusNotFound && temErroUnregistered(resposta):
		return ErrTokenInvalido
	default:
		return fmt.Errorf("push: fcm respondeu %d", status)
	}
}

// acessoAtual devolve o token em memória, ou busca um novo. A espera pela
// trava sai pelo ctx do envio. A busca não segue esse ctx: a biblioteca do
// oauth2 não cancela pelo contexto, então o prazo vai no Timeout do cliente.
func (f *FCM) acessoAtual(ctx context.Context) (string, error) {
	select {
	case f.trava <- struct{}{}:
	case <-ctx.Done():
		return "", fmt.Errorf("push: sem token de acesso no prazo: %w", ctx.Err())
	}
	defer func() { <-f.trava }()

	if f.token.Valid() {
		return f.token.AccessToken, nil
	}
	buscaCtx := context.WithValue(context.Background(), oauth2.HTTPClient, f.clienteDoToken())

	tok, err := f.cfg.TokenSource(buscaCtx).Token()
	if err != nil {
		return "", erroDeToken(err)
	}
	f.token = tok
	return tok.AccessToken, nil
}

// clienteDoToken copia o cliente do emissor com o menor Timeout positivo entre
// o dele e o prazo do emissor. A cópia nasce na busca, porque o prazo pode mudar.
func (f *FCM) clienteDoToken() *http.Client {
	hc := *f.cliente
	if hc.Timeout == 0 || f.prazo < hc.Timeout {
		hc.Timeout = f.prazo
	}
	return &hc
}

// erroDeToken traduz o erro da biblioteca. O erro dela pode trazer a resposta
// do provedor, então só o status sai.
func erroDeToken(err error) error {
	var re *oauth2.RetrieveError
	if errors.As(err, &re) && re.Response != nil {
		return fmt.Errorf("push: oauth respondeu %d", re.Response.StatusCode)
	}
	return errors.New("push: falha ao obter o token de acesso")
}

// post faz a requisição e devolve o status e o corpo lido com limite. Erro de
// rede sai sem detalhe, para não vazar o que foi enviado.
func (f *FCM) post(ctx context.Context, destino, tipoConteudo string, corpo []byte, autorizacao string) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, destino, bytes.NewReader(corpo))
	if err != nil {
		return 0, nil, errors.New("push: requisição não montou")
	}
	req.Header.Set("Content-Type", tipoConteudo)
	req.Header.Set("Authorization", autorizacao)
	resp, err := f.cliente.Do(req)
	if err != nil {
		return 0, nil, errors.New("push: falha de rede ao falar com o provedor")
	}
	defer resp.Body.Close()
	lido, err := io.ReadAll(io.LimitReader(resp.Body, limiteResposta))
	if err != nil {
		return 0, nil, errors.New("push: resposta do provedor ilegível")
	}
	return resp.StatusCode, lido, nil
}

// lerChave confere a chave PKCS#8 que o Google emite, com PKCS#1 como reserva.
func lerChave(pemChave string) (*rsa.PrivateKey, error) {
	bloco, _ := pem.Decode([]byte(pemChave))
	if bloco == nil {
		return nil, ErrCredencialFCM
	}
	if chave, err := x509.ParsePKCS8PrivateKey(bloco.Bytes); err == nil {
		if rsaChave, ok := chave.(*rsa.PrivateKey); ok {
			return rsaChave, nil
		}
		return nil, ErrCredencialFCM
	}
	chave, err := x509.ParsePKCS1PrivateKey(bloco.Bytes)
	if err != nil {
		return nil, ErrCredencialFCM
	}
	return chave, nil
}

// temErroUnregistered lê o detalhe do erro do FCM e procura UNREGISTERED.
func temErroUnregistered(corpo []byte) bool {
	var erro struct {
		Error struct {
			Details []struct {
				ErrorCode string `json:"errorCode"`
			} `json:"details"`
		} `json:"error"`
	}
	if err := json.Unmarshal(corpo, &erro); err != nil {
		return false
	}
	for _, d := range erro.Error.Details {
		if d.ErrorCode == "UNREGISTERED" {
			return true
		}
	}
	return false
}
