// Na web, a sessão é o cookie HttpOnly. O script não guarda nem lê nada.
export async function ler(): Promise<string | undefined> {
  return undefined;
}

export async function guardar(_token: string): Promise<void> {}

export async function apagar(): Promise<void> {}
