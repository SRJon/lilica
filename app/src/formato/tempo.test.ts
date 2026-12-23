import {
  horaCurta,
  diaEHora,
  diaPorExtenso,
  instanteDe,
  normalizarHora,
  somarDias,
  mascararHora,
  horaImpossivel,
} from './tempo';

const SAO_PAULO = 'America/Sao_Paulo';
const NOVA_IORQUE = 'America/New_York';

describe('instanteDe', () => {
  it('converte o horário do fuso do paciente para UTC em RFC 3339', () => {
    expect(instanteDe('2026-12-22', '09:30', SAO_PAULO)).toBe('2026-12-22T12:30:00Z');
  });

  it('usa o deslocamento do fuso no verão e no inverno', () => {
    expect(instanteDe('2026-07-01', '09:00', NOVA_IORQUE)).toBe('2026-07-01T13:00:00Z');
    expect(instanteDe('2026-12-22', '09:00', NOVA_IORQUE)).toBe('2026-12-22T14:00:00Z');
  });

  it('meia-noite sai como 00:00 do dia pedido, e não 24:00', () => {
    expect(instanteDe('2026-12-22', '00:00', SAO_PAULO)).toBe('2026-12-22T03:00:00Z');
  });

  it('hora que não existe na virada do horário de verão vai para o primeiro instante válido depois dela', () => {
    expect(instanteDe('2026-03-08', '02:30', NOVA_IORQUE)).toBe('2026-03-08T07:00:00Z');
  });

  it('hora repetida na volta do horário de verão fica com a primeira', () => {
    expect(instanteDe('2026-11-01', '01:30', NOVA_IORQUE)).toBe('2026-11-01T05:30:00Z');
  });

  it('dia, hora ou fuso inválido lança erro com nome claro', () => {
    expect(() => instanteDe('2026-02-30', '10:00', SAO_PAULO)).toThrow('Dia inválido');
    expect(() => instanteDe('2026-12-22', '25:00', SAO_PAULO)).toThrow('Hora inválida');
    expect(() => instanteDe('2026-12-22', '10:00', 'Marte/Olimpo')).toThrow('Fuso inválido');
  });
});

describe('diaEHora', () => {
  it('meia-noite local sai como 00:00 no mesmo dia', () => {
    expect(diaEHora('2026-12-22T03:00:00Z', SAO_PAULO)).toEqual({ dia: '2026-12-22', hora: '00:00' });
  });

  it('ida e volta com instanteDe devolve o mesmo dia e hora', () => {
    const instante = instanteDe('2026-07-01', '23:45', NOVA_IORQUE);
    expect(diaEHora(instante, NOVA_IORQUE)).toEqual({ dia: '2026-07-01', hora: '23:45' });
  });

  it('aceita fração de segundo e deslocamento, como o servidor pode mandar', () => {
    const esperado = { dia: '2026-12-22', hora: '09:30' };
    expect(diaEHora('2026-12-22T12:30:00.123456Z', SAO_PAULO)).toEqual(esperado);
    expect(diaEHora('2026-12-22T14:30:00+02:00', SAO_PAULO)).toEqual(esperado);
  });

  it('instante sem fuso, ou que não existe, é erro', () => {
    expect(() => diaEHora('2026-12-22T03:00:00', SAO_PAULO)).toThrow('Instante inválido');
    expect(() => diaEHora('2026-13-22T03:00:00Z', SAO_PAULO)).toThrow('Instante inválido');
  });
});

describe('somarDias', () => {
  it('vira ano, mês e fevereiro bissexto sem fuso', () => {
    expect(somarDias('2026-12-31', 1)).toBe('2027-01-01');
    expect(somarDias('2026-02-28', 1)).toBe('2026-03-01');
    expect(somarDias('2024-02-28', 1)).toBe('2024-02-29');
    expect(somarDias('2026-12-22', -7)).toBe('2026-12-15');
  });
});

describe('mascararHora', () => {
  // Cada caso digita um caractere por vez, como no teclado do celular.
  it.each([
    ['930', '09:30'],
    ['0930', '09:30'],
    ['1430', '14:30'],
    ['9:30', '09:30'],
    ['14:30', '14:30'],
    ['14h30', '14:30'],
    ['14305', '14:30'],
    ['0', '0'],
    ['14', '14:'],
    ['abc', ''],
  ])('digitar %s mostra %s', (teclas, esperado) => {
    let texto = '';
    for (const tecla of teclas) texto = mascararHora(texto + tecla, texto);
    expect(texto).toBe(esperado);
  });

  it('apagar tira os dois-pontos, e digitar de novo os traz', () => {
    expect(mascararHora('09', '09:')).toBe('09');
    expect(mascararHora('093', '09')).toBe('09:3');
    expect(mascararHora('', '0')).toBe('');
  });

  it('colar a hora inteira', () => {
    expect(mascararHora('9h05', '')).toBe('09:05');
    expect(mascararHora('1430', '')).toBe('14:30');
  });

  it('três algarismos ambíguos ficam pela metade, e não viram 01:43', () => {
    expect(mascararHora('143', '')).toBe('14:3');
  });

  // No Android, a tecla seguinte pode sair antes de a máscara voltar para o campo. Cada bit de
  // `atrasos` diz se o campo ainda mostrava o texto cru na tecla seguinte.
  it.each([
    ['930', '09:30'],
    ['945', '09:45'],
    ['0930', '09:30'],
    ['1430', '14:30'],
    ['2359', '23:59'],
    ['143', '14:3'],
    ['123', '12:3'],
  ])('digitar %s rápido dá %s em qualquer atraso', (teclas, esperado) => {
    for (let atrasos = 0; atrasos < 2 ** teclas.length; atrasos += 1) {
      let naTela = '';
      let mascarado = '';
      [...teclas].forEach((tecla, i) => {
        const cru = naTela + tecla;
        mascarado = mascararHora(cru, mascarado);
        naTela = atrasos & (1 << i) ? cru : mascarado;
      });
      expect(mascarado).toBe(esperado);
    }
  });

  // Uma hora válida e trocada não acusa nada: o texto fica como a pessoa escreveu.
  it.each([
    ['1:30', '14:30'],
    ['4:30', '14:30'],
    ['104:30', '14:30'],
    ['010:30', '01:30'],
    ['1:300', '1:30'],
    ['10:30', '1:30'],
  ])('editar no meio: %s, vindo de %s, fica como escrito', (texto, anterior) => {
    expect(mascararHora(texto, anterior)).toBe(texto);
  });

  it.each(['2026-12-23 14:30', 'Dose 1 as 14:30', '2:30 PM'])('colar %s não inventa hora', (texto) => {
    expect(mascararHora(texto, '')).toBe(texto);
  });
});

describe('horaImpossivel', () => {
  it.each([
    ['24:', true],
    ['09:6', true],
    ['23:59', false],
    ['09:', false],
    ['2', false],
    ['', false],
  ])('%s: %s', (texto, esperado) => expect(horaImpossivel(texto)).toBe(esperado));
});

describe('normalizarHora', () => {
  it('aceita 9:30, 0930, 930 e 9h30, e devolve HH:MM', () => {
    expect(normalizarHora('9:30')).toBe('09:30');
    expect(normalizarHora('0930')).toBe('09:30');
    expect(normalizarHora('930')).toBe('09:30');
    expect(normalizarHora('9h30')).toBe('09:30');
    expect(normalizarHora('23:55')).toBe('23:55');
  });

  it('texto ilegível ou hora fora do dia devolve null', () => {
    expect(normalizarHora('abc')).toBeNull();
    expect(normalizarHora('24:00')).toBeNull();
    expect(normalizarHora('9:3')).toBeNull();
    expect(normalizarHora('')).toBeNull();
  });
});

describe('diaPorExtenso', () => {
  it('escreve o dia por extenso em português', () => {
    expect(diaPorExtenso('2026-12-22')).toBe('22 de dezembro de 2026');
  });
});

describe('horaCurta', () => {
  it.each([
    ['08:05', '8h05'],
    ['14:00', '14h'],
    ['00:00', '0h'],
    ['23:59', '23h59'],
  ])('%s vira %s', (hora, esperado) => {
    expect(horaCurta(hora)).toBe(esperado);
  });
});
