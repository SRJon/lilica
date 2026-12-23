const ESPERA_DO_DOWNLOAD_MS = 60_000;

// Na web, o arquivo já é da pessoa: o app não guarda cópia.
export function apagarCopia(): void {}

export async function entregarArquivo(nome: string, conteudo: string): Promise<void> {
  const endereco = URL.createObjectURL(new Blob([conteudo], { type: 'application/json' }));
  const ligacao = document.createElement('a');
  ligacao.href = endereco;
  ligacao.download = nome;
  ligacao.click();
  // Soltar o endereço na hora cancela o download em alguns navegadores.
  setTimeout(() => URL.revokeObjectURL(endereco), ESPERA_DO_DOWNLOAD_MS);
}
