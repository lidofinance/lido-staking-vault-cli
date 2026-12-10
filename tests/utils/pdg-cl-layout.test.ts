import { describe, it, expect, vi } from 'vitest';
import {
  BaseError,
  ContractFunctionExecutionError,
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  getContract,
  Hex,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  ExecutionRevertedError,
  HttpRequestError,
} from 'viem';

import { PredepositGuaranteeAbi } from '../../abi/index.js';

vi.mock('utils', async () => {
  const logging = await vi.importActual<
    typeof import('utils/logging/console.js')
  >('../../utils/logging/console.js');
  const errorHandler = await vi.importActual<
    typeof import('utils/error-handler.js')
  >('../../utils/error-handler.js');

  return {
    ...logging,
    ...errorHandler,
    showSpinner: () => () => {},
    callReadMethodSilent: vi.fn(),
  };
});

vi.mock('contracts', () => ({ getPredepositGuaranteeContract: vi.fn() }));

const importSubject = async () => {
  const { readPdgClLayout } = await import('../../features/pdg.js');
  return readPdgClLayout;
};

type Contract = Parameters<Awaited<ReturnType<typeof importSubject>>>[0];

// Gloas layout (lidofinance/core#2017, CLGIndices.sol): plain uint256 gindexes
const VALIDATORS_PRE_GLOAS = 0x4bn;
const VALIDATORS = 0x166n;
const GLOAS_SLOT = 18446744073709551615n;
// Pre-Gloas layout: first validator gindex packed with the list depth
const PACKED_FIRST_VALIDATOR =
  '0x0000000000000000000000000000000000000000000000000096000000000028';

const wrap = (cause: BaseError, functionName: string) =>
  new ContractFunctionExecutionError(cause, { abi: [], functionName });

// What viem throws when the selector is unknown to the deployment, per node flavour
const missingGetter = (functionName: string) =>
  wrap(
    new ContractFunctionRevertedError({ abi: [], functionName }),
    functionName,
  );
const zeroData = (functionName: string) =>
  wrap(new ContractFunctionZeroDataError({ functionName }), functionName);
const nodeReverted = (functionName: string) =>
  wrap(
    new ExecutionRevertedError({ cause: new BaseError('execution reverted') }),
    functionName,
  );
// viem wraps transport failures in ContractFunctionExecutionError as well
const transportFailure = (functionName: string) =>
  wrap(
    new HttpRequestError({
      url: 'https://rpc.invalid',
      details: 'socket hang up',
    }),
    functionName,
  );

const absent =
  (make: (name: string) => Error = missingGetter) =>
  (functionName: string) =>
  async () => {
    throw make(functionName);
  };

const makeContract = (read: Record<string, () => Promise<unknown>>) =>
  ({
    read,
    address: '0x0000000000000000000000000000000000000001',
  }) as unknown as Contract;

const preGloasGetters = {
  GI_FIRST_VALIDATOR_PREV: async () => PACKED_FIRST_VALIDATOR,
  GI_FIRST_VALIDATOR_CURR: async () => PACKED_FIRST_VALIDATOR,
  PIVOT_SLOT: async () => 0n,
};

const PRE_GLOAS_RESULT = {
  isGloas: false,
  GI_FIRST_VALIDATOR_PREV: PACKED_FIRST_VALIDATOR,
  GI_FIRST_VALIDATOR_CURR: PACKED_FIRST_VALIDATOR,
  PIVOT_SLOT: 0n,
};

describe('readPdgClLayout', () => {
  it('reads the Gloas getters when the deployment exposes them', async () => {
    const readPdgClLayout = await importSubject();
    const prev = vi.fn();
    const curr = vi.fn();
    const pivotSlot = vi.fn();

    const result = await readPdgClLayout(
      makeContract({
        GI_VALIDATORS_PRE_GLOAS: async () => VALIDATORS_PRE_GLOAS,
        GI_VALIDATORS: async () => VALIDATORS,
        GLOAS_SLOT: async () => GLOAS_SLOT,
        GI_FIRST_VALIDATOR_PREV: prev,
        GI_FIRST_VALIDATOR_CURR: curr,
        PIVOT_SLOT: pivotSlot,
      }),
    );

    expect(result).toEqual({
      isGloas: true,
      GI_VALIDATORS_PRE_GLOAS: '0x4b',
      GI_VALIDATORS: '0x166',
      GLOAS_SLOT,
    });
    expect(prev).not.toHaveBeenCalled();
    expect(curr).not.toHaveBeenCalled();
    expect(pivotSlot).not.toHaveBeenCalled();
  });

  it.each([
    ['reverted', missingGetter],
    ['returned no data', zeroData],
    ['node reported execution reverted', nodeReverted],
  ])(
    'falls back to the pre-Gloas getters when the Gloas ones %s',
    async (_, make) => {
      const readPdgClLayout = await importSubject();
      const missing = absent(make);

      const result = await readPdgClLayout(
        makeContract({
          GI_VALIDATORS_PRE_GLOAS: missing('GI_VALIDATORS_PRE_GLOAS'),
          GI_VALIDATORS: missing('GI_VALIDATORS'),
          GLOAS_SLOT: missing('GLOAS_SLOT'),
          ...preGloasGetters,
        }),
      );

      expect(result).toEqual(PRE_GLOAS_RESULT);
    },
  );

  it('does not mix a Gloas slot getter into the pre-Gloas layout', async () => {
    const readPdgClLayout = await importSubject();

    const result = await readPdgClLayout(
      makeContract({
        // A deployment that renamed the gindexes always renamed the slot too
        GI_VALIDATORS_PRE_GLOAS: async () => VALIDATORS_PRE_GLOAS,
        GI_VALIDATORS: async () => VALIDATORS,
        GLOAS_SLOT: absent()('GLOAS_SLOT'),
        ...preGloasGetters,
      }),
    );

    expect(result).toEqual(PRE_GLOAS_RESULT);
  });

  it('names both layouts when the ABI matches neither deployment', async () => {
    const readPdgClLayout = await importSubject();
    const missing = absent();

    await expect(
      readPdgClLayout(
        makeContract({
          GI_VALIDATORS_PRE_GLOAS: missing('GI_VALIDATORS_PRE_GLOAS'),
          GI_VALIDATORS: missing('GI_VALIDATORS'),
          GLOAS_SLOT: missing('GLOAS_SLOT'),
          GI_FIRST_VALIDATOR_PREV: missing('GI_FIRST_VALIDATOR_PREV'),
          GI_FIRST_VALIDATOR_CURR: missing('GI_FIRST_VALIDATOR_CURR'),
          PIVOT_SLOT: missing('PIVOT_SLOT'),
        }),
      ),
    ).rejects.toThrow(/exposes neither the Gloas CL layout getters/);
  });

  it.each([
    ['a plain error', (_: string) => new Error('socket hang up')],
    ['a wrapped transport error', transportFailure],
  ])('rethrows %s instead of falling back', async (_, make) => {
    const readPdgClLayout = await importSubject();
    const prev = vi.fn();

    await expect(
      readPdgClLayout(
        makeContract({
          GI_VALIDATORS_PRE_GLOAS: absent(make)('GI_VALIDATORS_PRE_GLOAS'),
          GI_VALIDATORS: async () => VALIDATORS,
          GLOAS_SLOT: async () => GLOAS_SLOT,
          GI_FIRST_VALIDATOR_PREV: prev,
          GI_FIRST_VALIDATOR_CURR: prev,
          PIVOT_SLOT: prev,
        }),
      ),
    ).rejects.toThrow(/socket hang up/);

    expect(prev).not.toHaveBeenCalled();
  });
});

// Errors built by viem itself from raw RPC replies, as a deployed contract would produce them
describe('readPdgClLayout over a JSON-RPC transport', () => {
  const PRE_GLOAS_REPLIES: Record<string, unknown> = {
    GI_FIRST_VALIDATOR_PREV: PACKED_FIRST_VALIDATOR,
    GI_FIRST_VALIDATOR_CURR: PACKED_FIRST_VALIDATOR,
    PIVOT_SLOT: 0n,
  };

  const rpcError = (code: number, message: string) =>
    Object.assign(new Error(message), { code });

  // `gloasReply` answers every Gloas getter call, pre-Gloas getters answer with values
  // unless `preGloasReply` is given
  const makeRpcContract = (
    gloasReply: () => Promise<Hex>,
    preGloasReply?: () => Promise<Hex>,
  ) => {
    const calls: string[] = [];
    const request = async ({
      method,
      params,
    }: {
      method: string;
      params?: unknown;
    }) => {
      if (method === 'eth_chainId') return '0x1';
      if (method !== 'eth_call') throw new Error(`unexpected ${method}`);

      const [{ data }] = params as [{ data: Hex }];
      const { functionName } = decodeFunctionData({
        abi: PredepositGuaranteeAbi,
        data,
      });
      calls.push(functionName);

      if (functionName in PRE_GLOAS_REPLIES) {
        if (preGloasReply) return preGloasReply();
        return encodeFunctionResult({
          abi: PredepositGuaranteeAbi,
          functionName,
          result: PRE_GLOAS_REPLIES[functionName],
        } as Parameters<typeof encodeFunctionResult>[0]);
      }
      return gloasReply();
    };

    const client = createPublicClient({
      transport: custom({ request }, { retryCount: 0 }),
    });
    const contract = getContract({
      address: '0x0000000000000000000000000000000000000001',
      abi: PredepositGuaranteeAbi,
      client,
    }) as unknown as Contract;

    return { contract, calls };
  };

  it.each([
    ['returns empty data', async (): Promise<Hex> => '0x'],
    [
      'reverts with code 3',
      async (): Promise<Hex> => {
        throw Object.assign(rpcError(3, 'execution reverted'), { data: '0x' });
      },
    ],
    [
      'reverts with code -32000',
      async (): Promise<Hex> => {
        throw rpcError(-32000, 'execution reverted');
      },
    ],
  ])(
    'falls back to the pre-Gloas getters when a Gloas getter %s',
    async (_, gloasReply) => {
      const readPdgClLayout = await importSubject();
      const { contract } = makeRpcContract(gloasReply);

      await expect(readPdgClLayout(contract)).resolves.toEqual(
        PRE_GLOAS_RESULT,
      );
    },
  );

  it('rethrows an HTTP failure without trying the pre-Gloas getters', async () => {
    const readPdgClLayout = await importSubject();
    const { contract, calls } = makeRpcContract(async () => {
      throw new HttpRequestError({
        url: 'https://rpc.invalid',
        status: 502,
        details: 'Bad Gateway',
      });
    });

    await expect(readPdgClLayout(contract)).rejects.toThrow(/Bad Gateway/);
    expect(calls).not.toContain('PIVOT_SLOT');
  });

  it('reports the RPC message when every read fails with an internal error', async () => {
    const readPdgClLayout = await importSubject();
    const internalError = async (): Promise<Hex> => {
      throw rpcError(-32603, 'internal error');
    };
    const { contract } = makeRpcContract(internalError, internalError);

    await expect(readPdgClLayout(contract)).rejects.toThrow(
      /GLOAS_SLOT: internal error\).*PIVOT_SLOT: internal error\).*retry or switch the RPC/,
    );
  });
});
