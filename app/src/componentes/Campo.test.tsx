import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { Campo } from './Campo';
import { Numero, type NumeroProps } from './Numero';
import {
  compararQuantidade,
  lerQuantidade,
  mostrarQuantidade,
  somarQuantidade,
  subtrairQuantidade,
} from '../formato/quantidade';

jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => 'light',
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
  },
}));

// Numero é controlado: este estado faz o papel do pai e deixa o valor andar entre toques.
function Estado({
  inicial,
  ouvir,
  ...resto
}: Omit<NumeroProps, 'valor' | 'aoAlterar'> & { inicial: string; ouvir: (v: string) => void }) {
  const [valor, setValor] = React.useState(inicial);
  return (
    <Numero
      {...resto}
      valor={valor}
      aoAlterar={(v) => {
        setValor(v);
        ouvir(v);
      }}
    />
  );
}

describe('Campo', () => {
  it('rotulo ligado: o campo se acha pelo nome do rótulo e entrega o texto', async () => {
    const aoAlterar = jest.fn();
    await rn.render(<Campo rotulo="Nome" valor="" aoAlterar={aoAlterar} />);
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Nome'), 'Ana');
    expect(aoAlterar).toHaveBeenCalledWith('Ana');
  });

  it('erro ligado: o erro aparece embaixo, anunciado, e o campo o cita', async () => {
    await rn.render(<Campo rotulo="Nome" valor="" aoAlterar={() => undefined} erro="Preencha o nome." />);
    const alerta = rn.screen.getByRole('alert');
    expect(alerta).toHaveTextContent('Preencha o nome.');
    expect(alerta.props['aria-live'] ?? alerta.props.accessibilityLiveRegion).toBe('assertive');
    const campo = rn.screen.getByLabelText('Nome');
    expect(campo.props['aria-invalid']).toBe(true);
    expect(campo.props['aria-describedby']).toBe(alerta.props.nativeID);
    expect(campo).toHaveStyle({ borderColor: '#A81C28' });
  });

  it('sem erro: não há alerta e a borda segue o contorno', async () => {
    await rn.render(<Campo rotulo="Nome" valor="" aoAlterar={() => undefined} />);
    expect(rn.screen.queryByRole('alert')).toBeNull();
    // A região viva existe antes do erro. Sem ela montada, o Android não anuncia a mudança.
    expect(JSON.stringify(rn.screen.toJSON())).toContain('"aria-live":"assertive"');
    expect(rn.screen.getByLabelText('Nome')).toHaveStyle({ borderColor: '#6B7890' });
  });

  it('mostrar senha: começa oculta e o botão alterna, com nome acessível', async () => {
    await rn.render(<Campo rotulo="Senha" valor="" aoAlterar={() => undefined} senha />);
    expect(rn.screen.getByLabelText('Senha').props.secureTextEntry).toBe(true);
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Mostrar senha' }));
    expect(rn.screen.getByLabelText('Senha').props.secureTextEntry).toBe(false);
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Ocultar senha' }));
    expect(rn.screen.getByLabelText('Senha').props.secureTextEntry).toBe(true);
  });

  it('enter envia: a tecla de envio chama aoEnviar', async () => {
    const aoEnviar = jest.fn();
    await rn.render(<Campo rotulo="Senha" valor="x" aoAlterar={() => undefined} senha aoEnviar={aoEnviar} />);
    await rn.fireEvent(rn.screen.getByLabelText('Senha'), 'submitEditing');
    expect(aoEnviar).toHaveBeenCalledTimes(1);
  });

  it('senha nova: o gerenciador sabe se é a guardada ou uma nova', async () => {
    await rn.render(<Campo rotulo="Senha" valor="" aoAlterar={() => undefined} senha />);
    expect(rn.screen.getByLabelText('Senha').props.autoComplete).toBe('current-password');
    await rn.screen.rerender(<Campo rotulo="Senha" valor="" aoAlterar={() => undefined} senhaNova />);
    expect(rn.screen.getByLabelText('Senha').props.autoComplete).toBe('new-password');
    expect(rn.screen.getByLabelText('Senha').props.secureTextEntry).toBe(true);
  });

  it('senha visível não passa pelo corretor', async () => {
    await rn.render(<Campo rotulo="Senha" valor="" aoAlterar={() => undefined} senha />);
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Mostrar senha' }));
    expect(rn.screen.getByLabelText('Senha').props.autoCorrect).toBe(false);
  });

  it('apoio: a dica fica ligada ao campo, e o erro toma o lugar dela', async () => {
    const campo = (erro?: string) => <Campo rotulo="Seu nome" valor="" aoAlterar={() => undefined} apoio="Aparece nos registros." erro={erro} />;
    await rn.render(campo());
    expect(rn.screen.getByText('Aparece nos registros.')).toBeTruthy();
    expect(rn.screen.getByLabelText('Seu nome').props['aria-describedby']).toBeTruthy();
    await rn.screen.rerender(campo('Digite seu nome.'));
    expect(rn.screen.queryByText('Aparece nos registros.')).toBeNull();
    expect(rn.screen.getByText('Digite seu nome.')).toBeTruthy();
  });

  it('linhas: texto livre aceita várias linhas, e Enter não envia', async () => {
    const aoEnviar = jest.fn();
    await rn.render(<Campo rotulo="Observação" valor="" aoAlterar={() => undefined} linhas={3} aoEnviar={aoEnviar} />);
    const campo = rn.screen.getByLabelText('Observação');
    expect(campo).toHaveProp('multiline', true);
    expect(campo).toHaveStyle({ minHeight: 3 * 26 + 24 });
    await rn.fireEvent(campo, 'submitEditing');
    expect(aoEnviar).not.toHaveBeenCalled();
  });

  it('alvo: campo com 52 px de altura mínima', async () => {
    await rn.render(<Campo rotulo="Nome" valor="" aoAlterar={() => undefined} />);
    expect(rn.screen.getByLabelText('Nome')).toHaveStyle({ minHeight: 52 });
  });
});

describe('quantidade', () => {
  it('virgula: 0,5 vira 0.5, e volta como 0,5', () => {
    expect(lerQuantidade('0,5')).toBe('0.5');
    expect(mostrarQuantidade('0.5')).toBe('0,5');
  });

  it('vazio: texto vazio vira null, nunca zero', () => {
    expect(lerQuantidade('')).toBeNull();
    expect(lerQuantidade('   ')).toBeNull();
  });

  it('recusa letra, sinal, dois separadores e mais de três casas', () => {
    for (const ruim of ['a', '1a', '-1', '+1', '1,2,3', '1.2.3', '1.2345', '.', ',', '1 2']) {
      expect(lerQuantidade(ruim)).toBeNull();
    }
  });

  it('lerQuantidade recusa vírgula com três casas terminadas em zero, que pode ser milhar', () => {
    for (const duvidosa of ['1,000', '1,500', '2,250', '10,000', '01,500']) {
      expect([duvidosa, lerQuantidade(duvidosa)]).toEqual([duvidosa, null]);
    }
    for (const [clara, lida] of [
      ['0,125', '0.125'],
      ['0,250', '0.25'],
      ['0,500', '0.5'],
      ['1,125', '1.125'],
      ['1,25', '1.25'],
      ['2,5', '2.5'],
    ]) {
      expect([clara, lerQuantidade(clara)]).toEqual([clara, lida]);
    }
  });

  it.each([
    ['1,500', 'Escreva 1,5 ou 1500.'],
    ['1,000', 'Escreva 1 ou 1000.'],
    ['2,250', 'Escreva 2,25 ou 2250.'],
  ])('Numero: %s não vira valor, e a mensagem mostra as duas formas', async (digitado, mensagem) => {
    const aoAlterar = jest.fn();
    await rn.render(<Numero rotulo="Quantidade" valor="" passo="1" aoAlterar={aoAlterar} />);
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Quantidade'), digitado);
    expect(aoAlterar).toHaveBeenLastCalledWith('');
    expect(rn.screen.getByText(mensagem)).toBeTruthy();
  });

  it('ponto de milhar: 1.500 e 10.000 são recusados, nunca viram 1,5 e 10', () => {
    expect(lerQuantidade('1.500')).toBeNull();
    expect(lerQuantidade('10.000')).toBeNull();
  });

  it('valor do contrato com três casas soma certo', () => {
    expect(somarQuantidade('1.500', '0.125')).toBe('1.625');
  });

  it('limite do contrato: nove dígitos inteiros', () => {
    expect(lerQuantidade('999999999,999')).toBe('999999999.999');
    expect(lerQuantidade('1000000000')).toBeNull();
  });

  it('aceita ponto e vírgula, e tira zero sobrando', () => {
    expect(lerQuantidade('1.50')).toBe('1.5');
    expect(lerQuantidade('0.125')).toBe('0.125');
    expect(lerQuantidade(',5')).toBe('0.5');
    expect(lerQuantidade('00,0')).toBe('0');
    expect(mostrarQuantidade('2.000')).toBe('2');
    expect(mostrarQuantidade('0.50')).toBe('0,5');
    expect(mostrarQuantidade('10')).toBe('10');
  });

  it('passo: soma e subtrai em milésimos, sem erro de arredondamento', () => {
    expect(somarQuantidade('0.1', '0.2')).toBe('0.3');
    expect(subtrairQuantidade('0.3', '0.1')).toBe('0.2');
    expect(subtrairQuantidade('0.1', '0.2')).toBe('0');
    expect(compararQuantidade('0.5', '0.25')).toBe(1);
  });
});

describe('Numero', () => {
  it('rotulo ligado e unidade: o campo se acha pelo nome do rótulo', async () => {
    await rn.render(<Numero rotulo="Quantidade" valor="" aoAlterar={() => undefined} passo="0.5" unidade="ml" />);
    expect(rn.screen.getByLabelText('Quantidade')).toBeTruthy();
    expect(rn.screen.getByText('ml')).toBeTruthy();
    expect(rn.screen.getByLabelText('Quantidade').props['aria-describedby']).toBeTruthy();
  });

  it('virgula: digitar 0,5 entrega 0.5 e mostra 0,5', async () => {
    const ouvir = jest.fn();
    await rn.render(<Estado rotulo="Quantidade" inicial="" passo="0.5" ouvir={ouvir} />);
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Quantidade'), '0,5');
    expect(ouvir).toHaveBeenLastCalledWith('0.5');
    expect(rn.screen.getByLabelText('Quantidade').props.value).toBe('0,5');
  });

  it('digitando: "0," fica como foi escrito e entrega 0', async () => {
    const ouvir = jest.fn();
    await rn.render(<Estado rotulo="Quantidade" inicial="" passo="0.5" ouvir={ouvir} />);
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Quantidade'), '0,');
    expect(rn.screen.getByLabelText('Quantidade').props.value).toBe('0,');
    expect(ouvir).toHaveBeenLastCalledWith('0');
  });

  it('vazio: apagar o texto entrega vazio, nunca zero', async () => {
    const ouvir = jest.fn();
    await rn.render(<Estado rotulo="Quantidade" inicial="2" passo="0.5" ouvir={ouvir} />);
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Quantidade'), '');
    expect(ouvir).toHaveBeenLastCalledWith('');
  });

  it('nunca sugere valor: vazio continua vazio sem toque', async () => {
    const ouvir = jest.fn();
    await rn.render(<Estado rotulo="Quantidade" inicial="" passo="0.5" ouvir={ouvir} />);
    expect(rn.screen.getByLabelText('Quantidade').props.value).toBe('');
    expect(ouvir).not.toHaveBeenCalled();
  });

  it('passo: dez mais de 0,1 chegam a 1, e menos volta', async () => {
    const ouvir = jest.fn();
    await rn.render(<Estado rotulo="Quantidade" inicial="0" passo="0.1" ouvir={ouvir} />);
    for (let i = 0; i < 10; i++) {
      await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Aumentar Quantidade' }));
    }
    expect(ouvir).toHaveBeenLastCalledWith('1');
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Diminuir Quantidade' }));
    expect(ouvir).toHaveBeenLastCalledWith('0.9');
  });

  it('minimo: menos não passa do mínimo e fica desabilitado nele', async () => {
    const ouvir = jest.fn();
    await rn.render(
      <Estado rotulo="Quantidade" inicial="0.5" passo="0.5" minimo="0.5" ouvir={ouvir} />,
    );
    const menos = rn.screen.getByRole('button', { name: 'Diminuir Quantidade', disabled: true });
    await rn.fireEvent.press(menos);
    expect(ouvir).not.toHaveBeenCalled();
  });

  it('alvo: botões de passo com 52 px e nome com o rótulo do campo', async () => {
    await rn.render(<Numero rotulo="Quantidade" valor="1" aoAlterar={() => undefined} passo="0.5" />);
    expect(rn.screen.getByRole('button', { name: 'Aumentar Quantidade' })).toHaveStyle({ width: 52, minHeight: 52 });
    expect(rn.screen.getByRole('button', { name: 'Diminuir Quantidade' })).toHaveStyle({ width: 52, minHeight: 52 });
  });

  it('texto invalido: fica na tela, entrega vazio e o erro o acompanha', async () => {
    const ouvir = jest.fn();
    await rn.render(
      <Estado rotulo="Quantidade" inicial="" passo="0.5" ouvir={ouvir} erro="Preencha a quantidade." />,
    );
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Quantidade'), '0,1234');
    const campo = rn.screen.getByLabelText('Quantidade');
    expect(ouvir).toHaveBeenLastCalledWith('');
    expect(campo.props.value).toBe('0,1234');
    expect(rn.screen.getByRole('alert')).toHaveTextContent(/só números, com vírgula/);
    expect(campo.props['aria-describedby']).toBe(rn.screen.getByRole('alert').props.nativeID);
    expect(campo).toHaveStyle({ borderColor: '#A81C28' });
  });

  it('milhar com ponto: o próprio campo diz o motivo e entrega vazio', async () => {
    const ouvir = jest.fn();
    await rn.render(<Estado rotulo="Quantidade" inicial="" passo="0.5" ouvir={ouvir} />);
    expect(rn.screen.queryByRole('alert')).toBeNull();
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Quantidade'), '1.500');
    expect(ouvir).toHaveBeenLastCalledWith('');
    expect(rn.screen.getByRole('alert')).toHaveTextContent(/Milhar vai sem ponto/);
  });

  it('valor de três casas do contrato aparece e soma sem erro', async () => {
    const ouvir = jest.fn();
    await rn.render(<Estado rotulo="Quantidade" inicial="1.125" passo="0.5" ouvir={ouvir} />);
    expect(rn.screen.getByLabelText('Quantidade').props.value).toBe('1,125');
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Aumentar Quantidade' }));
    expect(ouvir).toHaveBeenLastCalledWith('1.625');
  });

  it('teto: mais não passa do limite do contrato', async () => {
    const ouvir = jest.fn();
    await rn.render(<Estado rotulo="Quantidade" inicial="999999999.5" passo="0.5" ouvir={ouvir} />);
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Aumentar Quantidade' }));
    expect(ouvir).not.toHaveBeenCalled();
  });

  it('texto antigo não volta depois do botão', async () => {
    const props = { rotulo: 'Quantidade', passo: '0.5', aoAlterar: () => undefined };
    await rn.render(<Numero {...props} valor="" />);
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Quantidade'), 'abc');
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Aumentar Quantidade' }));
    await rn.screen.rerender(<Numero {...props} valor="0.5" />);
    await rn.screen.rerender(<Numero {...props} valor="" />);
    expect(rn.screen.getByLabelText('Quantidade').props.value).toBe('');
  });

  it('menos desabilitado muda de aparência', async () => {
    await rn.render(<Numero rotulo="Quantidade" valor="" aoAlterar={() => undefined} passo="1" />);
    expect(rn.screen.getByRole('button', { name: 'Diminuir Quantidade' })).toHaveStyle({ opacity: 0.5 });
  });
});
