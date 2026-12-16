import { ssz } from '@lodestar/types';
import {
  ListCompositeType,
  ProgressiveListCompositeType,
} from '@chainsafe/ssz';

import { logResult } from 'utils';

import { SupportedFork } from './constants.js';

// Gloas verifiers (lidofinance/core#2017) take the validators field gindex as a
// plain uint256 constant, see CLGIndices.sol. Verifiers deployed before Gloas take
// the first validator gindex packed with the list depth as constructor args.
const PRE_GLOAS_CONSTANT = 'VALIDATORS_PRE_GLOAS';
const GLOAS_CONSTANT = 'VALIDATORS';
const NOT_APPLICABLE = '-';

export const getFirstValidatorGIndex = (forks: string[]) => {
  const rows = forks.map((fork) => {
    const Fork = ssz[fork as keyof typeof SupportedFork];
    if (!Fork) throw new Error(`Fork name [${fork}] is not supported`);

    const validators = Fork.BeaconState.getPathInfo(['validators']);
    const validatorsGIndex = toHexString(validators.gindex);

    // Gloas: the list is progressive, so it has no fixed depth to pack and no
    // pre-Gloas verifier can prove against it.
    if (validators.type instanceof ProgressiveListCompositeType) {
      return [fork, validatorsGIndex, GLOAS_CONSTANT, NOT_APPLICABLE];
    }

    if (!(validators.type instanceof ListCompositeType)) {
      throw new TypeError(`Unexpected validators type for fork [${fork}]`);
    }

    const gI = Fork.BeaconState.getPathInfo(['validators', 0]).gindex;
    return [
      fork,
      validatorsGIndex,
      PRE_GLOAS_CONSTANT,
      toBytes32String(pack(gI, widthOf(validators.type.limit))),
    ];
  });

  logResult({
    data: rows,
    params: {
      head: [
        'Fork',
        'Validators GIndex',
        'CLGIndices constant',
        'Packed first validator GIndex (pre-Gloas verifier)',
      ],
    },
  });
};

const widthOf = (limit: number) => (limit ? BigInt(Math.log2(limit)) : 0n);

const pack = (gI: bigint, width: bigint) => {
  return (gI << 8n) | width;
};

const toBytes32String = (gI: bigint) => {
  return `0x${gI.toString(16).padStart(64, '0')}`;
};

const toHexString = (gI: bigint) => `0x${gI.toString(16)}`;
