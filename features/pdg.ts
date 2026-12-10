import {
  BaseError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  ExecutionRevertedError,
  Hex,
  hexToBigInt,
} from 'viem';
import {
  printError,
  showSpinner,
  logResult,
  callReadMethodSilent,
  toHex,
} from 'utils';
import {
  getPredepositGuaranteeContract,
  PredepositGuaranteeContract,
} from 'contracts';

import { checkPdgIsPaused } from './deposits/pdg.js';

export const VALIDATOR_STAGES = {
  0: 'NONE',
  1: 'PREDEPOSITED',
  2: 'PROVEN',
  3: 'ACTIVATED',
  5: 'COMPENSATED',
};

/**
 * A missing getter reverts (no selector, no fallback) or returns no data. A
 * transport failure is wrapped in ContractFunctionExecutionError too, so check
 * the cause rather than the wrapper.
 */
const isMissingGetter = (err: unknown) =>
  err instanceof ContractFunctionExecutionError &&
  !!err.walk(
    (e) =>
      e instanceof ContractFunctionRevertedError ||
      e instanceof ContractFunctionZeroDataError ||
      e instanceof ExecutionRevertedError,
  );

// viem reports an RPC "internal error" (-32603) the same way as a revert, so the
// node's own message is the only way to tell them apart
const describeReadError = (err: unknown) =>
  err instanceof BaseError
    ? err.details || err.shortMessage
    : err instanceof Error
      ? err.message
      : String(err);

// GIndex is a plain uint256 in the Gloas layout, print it like CLGIndices.sol does
const formatGIndex = (gI: bigint) => `0x${gI.toString(16)}`;

/**
 * PDG describes the CL state layout differently once redeployed for Gloas
 * (lidofinance/core#2017, CLProofVerifier): GIndex becomes a plain uint256
 * instead of a packed bytes32, GI_FIRST_VALIDATOR_PREV/CURR become the
 * validators field gindexes GI_VALIDATORS_PRE_GLOAS/GI_VALIDATORS, and
 * PIVOT_SLOT becomes GLOAS_SLOT. Networks are upgraded at different times and
 * one ABI serves them all, so read whichever set the deployment exposes.
 */
export const readPdgClLayout = async (
  contract: PredepositGuaranteeContract,
) => {
  let gloasReadError: unknown;
  try {
    const [GI_VALIDATORS_PRE_GLOAS, GI_VALIDATORS, GLOAS_SLOT] =
      await Promise.all([
        contract.read.GI_VALIDATORS_PRE_GLOAS(),
        contract.read.GI_VALIDATORS(),
        contract.read.GLOAS_SLOT(),
      ]);
    return {
      isGloas: true as const,
      GI_VALIDATORS_PRE_GLOAS: formatGIndex(GI_VALIDATORS_PRE_GLOAS),
      GI_VALIDATORS: formatGIndex(GI_VALIDATORS),
      GLOAS_SLOT,
    };
  } catch (err) {
    if (!isMissingGetter(err)) throw err;
    gloasReadError = err;
  }

  try {
    const [GI_FIRST_VALIDATOR_CURR, GI_FIRST_VALIDATOR_PREV, PIVOT_SLOT] =
      await Promise.all([
        contract.read.GI_FIRST_VALIDATOR_CURR(),
        contract.read.GI_FIRST_VALIDATOR_PREV(),
        contract.read.PIVOT_SLOT(),
      ]);
    return {
      isGloas: false as const,
      GI_FIRST_VALIDATOR_CURR,
      GI_FIRST_VALIDATOR_PREV,
      PIVOT_SLOT,
    };
  } catch (err) {
    if (!isMissingGetter(err)) throw err;
    // Neither layout answered: the vendored ABI no longer matches the deployment,
    // or the RPC failed both reads in a way viem reports as a revert
    throw new Error(
      `PredepositGuarantee at ${contract.address} exposes neither the Gloas CL layout getters ` +
        `(GI_VALIDATORS_PRE_GLOAS/GI_VALIDATORS/GLOAS_SLOT: ${describeReadError(gloasReadError)}) ` +
        `nor the pre-Gloas ones (GI_FIRST_VALIDATOR_CURR/PREV, PIVOT_SLOT: ${describeReadError(err)}). ` +
        'If these are RPC errors rather than reverts, retry or switch the RPC; ' +
        'otherwise check abi/PredepositGuarantee.ts against the deployed contract.',
      { cause: err },
    );
  }
};

// Get base info
export const getPdgBaseInfo = async () => {
  const hideSpinner = showSpinner();
  try {
    const contract = await getPredepositGuaranteeContract();
    const [
      DEFAULT_ADMIN_ROLE,
      RESUME_ROLE,
      PAUSE_ROLE,
      BEACON_ROOTS,
      clLayout,
      GI_PUBKEY_WC_PARENT,
      GI_STATE_ROOT,
      MAX_SUPPORTED_WC_VERSION,
      MIN_SUPPORTED_WC_VERSION,
      PREDEPOSIT_AMOUNT,
      isPaused,
      resumeSinceTimestamp,
    ] = await Promise.all([
      contract.read.DEFAULT_ADMIN_ROLE(),
      contract.read.RESUME_ROLE(),
      contract.read.PAUSE_ROLE(),
      contract.read.BEACON_ROOTS(),
      readPdgClLayout(contract),
      contract.read.GI_PUBKEY_WC_PARENT(),
      contract.read.GI_STATE_ROOT(),
      contract.read.MAX_SUPPORTED_WC_VERSION(),
      contract.read.MIN_SUPPORTED_WC_VERSION(),
      contract.read.PREDEPOSIT_AMOUNT(),
      contract.read.isPaused(),
      contract.read.getResumeSinceTimestamp(),
    ]);

    const CONTRACT_ADDRESS = contract.address;
    const { isGloas, ...layout } = clLayout;
    // The ABI keeps these as bytes32 so the read decodes on both layouts; a Gloas
    // deployment returns them as plain uint256
    const rootGIndexes = isGloas
      ? {
          GI_PUBKEY_WC_PARENT: formatGIndex(hexToBigInt(GI_PUBKEY_WC_PARENT)),
          GI_STATE_ROOT: formatGIndex(hexToBigInt(GI_STATE_ROOT)),
        }
      : { GI_PUBKEY_WC_PARENT, GI_STATE_ROOT };

    hideSpinner();

    const payload = {
      CONTRACT_ADDRESS,
      DEFAULT_ADMIN_ROLE,
      RESUME_ROLE,
      PAUSE_ROLE,
      BEACON_ROOTS,
      ...layout,
      ...rootGIndexes,
      MAX_SUPPORTED_WC_VERSION,
      MIN_SUPPORTED_WC_VERSION,
      PREDEPOSIT_AMOUNT,
      isPaused,
      resumeSinceTimestamp,
    };

    logResult({
      data: Object.entries(payload).map(([key, value]) => [key, value]),
    });

    await checkPdgIsPaused(contract);
  } catch (err) {
    hideSpinner();
    printError(err, 'Error when getting base info');
  }
};

export const getPdgRoles = async () => {
  const hideSpinner = showSpinner();

  try {
    const contract = await getPredepositGuaranteeContract();

    const DEFAULT_ADMIN_ROLE = await contract.read.DEFAULT_ADMIN_ROLE();
    const RESUME_ROLE = await contract.read.RESUME_ROLE();
    const PAUSE_ROLE = await contract.read.PAUSE_ROLE();

    const roles = {
      DEFAULT_ADMIN_ROLE,
      RESUME_ROLE,
      PAUSE_ROLE,
    };

    const result = await Promise.all(
      Object.entries(roles).map(async ([key, value]) => {
        const accounts = await contract.read.getRoleMembers([value]);
        return {
          Role: key,
          Keccak: value,
          Members: accounts.length > 0 ? accounts.join(', ') : 'None',
        };
      }),
    );
    hideSpinner();
    logResult({
      data: result.map(({ Role, Keccak, Members }) => [Role, Keccak, Members]),
      params: {
        head: ['Role', 'Keccak', 'Members'],
      },
    });

    await checkPdgIsPaused(contract);
  } catch (err) {
    hideSpinner();
    printError(err, 'Error when getting roles');
  }
};

export const getValidatorStatus = async (validatorPubkey: Hex) => {
  const hideSpinner = showSpinner();
  const hexValidatorPubkey = toHex(validatorPubkey);

  try {
    const contract = await getPredepositGuaranteeContract();

    const { stage, stakingVault, nodeOperator } = await callReadMethodSilent({
      contract,
      methodName: 'validatorStatus',
      payload: [[hexValidatorPubkey]],
    });

    hideSpinner();

    const validatorStage =
      VALIDATOR_STAGES[stage as keyof typeof VALIDATOR_STAGES];
    logResult({
      data: [
        ['Validator pubkey', hexValidatorPubkey],
        ['Stage', `${validatorStage} (${stage})`],
        ['Staking vault', stakingVault],
        ['Node operator', nodeOperator],
      ],
    });

    await checkPdgIsPaused(contract);
  } catch (err) {
    hideSpinner();
    printError(err, 'Error when getting validator status');
  }
};
