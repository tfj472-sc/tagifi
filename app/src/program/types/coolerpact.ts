/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/coolerpact.json`.
 */
export type Coolerpact = {
  "address": "6wrggccGbiCrdRV96UY1xZzkK2sYuUeVt1nN9Y6Eg37k",
  "metadata": {
    "name": "coolerpact",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "CoolerPact: USDC escrow that pays dukas when rival drinks get fair cooler space"
  },
  "instructions": [
    {
      "name": "createCampaign",
      "discriminator": [
        111,
        131,
        187,
        98,
        160,
        193,
        114,
        244
      ],
      "accounts": [
        {
          "name": "sponsor",
          "writable": true,
          "signer": true
        },
        {
          "name": "mint"
        },
        {
          "name": "campaign",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  97,
                  109,
                  112,
                  97,
                  105,
                  103,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "sponsor"
              },
              {
                "kind": "arg",
                "path": "campaignId"
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "campaign"
              }
            ]
          }
        },
        {
          "name": "tokenProgram"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "campaignId",
          "type": "u64"
        },
        {
          "name": "name",
          "type": "string"
        },
        {
          "name": "specHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "verifiers",
          "type": {
            "array": [
              "pubkey",
              3
            ]
          }
        },
        {
          "name": "threshold",
          "type": "u8"
        },
        {
          "name": "rewardPerClaim",
          "type": "u64"
        },
        {
          "name": "minRivalShareBps",
          "type": "u16"
        },
        {
          "name": "startTs",
          "type": "i64"
        },
        {
          "name": "periodSecs",
          "type": "i64"
        },
        {
          "name": "numPeriods",
          "type": "u32"
        },
        {
          "name": "challengeSecs",
          "type": "i64"
        },
        {
          "name": "captureTtlSlots",
          "type": "u64"
        }
      ]
    },
    {
      "name": "dispute",
      "discriminator": [
        216,
        92,
        128,
        146,
        202,
        85,
        135,
        73
      ],
      "accounts": [
        {
          "name": "sponsor",
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign",
          "relations": [
            "claim"
          ]
        },
        {
          "name": "claim",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "enrollOutlet",
      "discriminator": [
        10,
        150,
        206,
        54,
        147,
        224,
        129,
        136
      ],
      "accounts": [
        {
          "name": "sponsor",
          "writable": true,
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign",
          "writable": true
        },
        {
          "name": "owner"
        },
        {
          "name": "outlet",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  111,
                  117,
                  116,
                  108,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "campaign"
              },
              {
                "kind": "account",
                "path": "owner"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "coolerId",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "expireDispute",
      "docs": [
        "Permissionless: release a dispute the auditor left unresolved for",
        "DISPUTE_TIMEOUT_SECS, in the duka's favour (claim becomes settleable)."
      ],
      "discriminator": [
        241,
        116,
        178,
        182,
        234,
        173,
        61,
        120
      ],
      "accounts": [
        {
          "name": "signer",
          "signer": true
        },
        {
          "name": "campaign",
          "relations": [
            "claim"
          ]
        },
        {
          "name": "claim",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "fund",
      "discriminator": [
        218,
        188,
        111,
        221,
        152,
        113,
        174,
        7
      ],
      "accounts": [
        {
          "name": "sponsor",
          "writable": true,
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign"
        },
        {
          "name": "mint",
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "sponsorToken",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "tokenProgram"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "resolveDispute",
      "discriminator": [
        231,
        6,
        202,
        6,
        96,
        103,
        12,
        230
      ],
      "accounts": [
        {
          "name": "auditor",
          "signer": true
        },
        {
          "name": "campaign",
          "writable": true,
          "relations": [
            "claim",
            "outlet"
          ]
        },
        {
          "name": "claim",
          "writable": true
        },
        {
          "name": "outlet",
          "writable": true,
          "relations": [
            "claim"
          ]
        }
      ],
      "args": [
        {
          "name": "uphold",
          "type": "bool"
        }
      ]
    },
    {
      "name": "settle",
      "discriminator": [
        175,
        42,
        185,
        87,
        144,
        131,
        102,
        212
      ],
      "accounts": [
        {
          "name": "signer",
          "signer": true
        },
        {
          "name": "campaign",
          "writable": true,
          "relations": [
            "outlet",
            "claim"
          ]
        },
        {
          "name": "outlet",
          "writable": true,
          "relations": [
            "claim"
          ]
        },
        {
          "name": "claim",
          "writable": true
        },
        {
          "name": "mint",
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "ownerToken",
          "writable": true
        },
        {
          "name": "tokenProgram"
        }
      ],
      "args": []
    },
    {
      "name": "startCapture",
      "discriminator": [
        92,
        44,
        243,
        223,
        61,
        222,
        214,
        234
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true,
          "relations": [
            "outlet"
          ]
        },
        {
          "name": "campaign",
          "relations": [
            "outlet"
          ]
        },
        {
          "name": "outlet",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  111,
                  117,
                  116,
                  108,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "campaign"
              },
              {
                "kind": "account",
                "path": "owner"
              }
            ]
          }
        },
        {
          "name": "claim",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  108,
                  97,
                  105,
                  109
                ]
              },
              {
                "kind": "account",
                "path": "outlet"
              },
              {
                "kind": "arg",
                "path": "period"
              }
            ]
          }
        },
        {
          "name": "slotHashes",
          "address": "SysvarS1otHashes111111111111111111111111111"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "period",
          "type": "u32"
        }
      ]
    },
    {
      "name": "submitAttestations",
      "discriminator": [
        13,
        47,
        32,
        104,
        203,
        221,
        98,
        138
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true,
          "relations": [
            "claim"
          ]
        },
        {
          "name": "campaign",
          "writable": true,
          "relations": [
            "outlet",
            "claim"
          ]
        },
        {
          "name": "outlet",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  111,
                  117,
                  116,
                  108,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "campaign"
              },
              {
                "kind": "account",
                "path": "owner"
              }
            ]
          },
          "relations": [
            "claim"
          ]
        },
        {
          "name": "claim",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  108,
                  97,
                  105,
                  109
                ]
              },
              {
                "kind": "account",
                "path": "outlet"
              },
              {
                "kind": "account",
                "path": "claim.period",
                "account": "claim"
              }
            ]
          }
        },
        {
          "name": "photoSeen",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  104,
                  111,
                  116,
                  111
                ]
              },
              {
                "kind": "arg",
                "path": "photoHash"
              }
            ]
          }
        },
        {
          "name": "instructions",
          "address": "Sysvar1nstructions1111111111111111111111111"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "photoHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "withdrawRemaining",
      "discriminator": [
        68,
        143,
        141,
        61,
        147,
        204,
        19,
        181
      ],
      "accounts": [
        {
          "name": "sponsor",
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign"
        },
        {
          "name": "mint",
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "sponsorToken",
          "writable": true
        },
        {
          "name": "tokenProgram"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "campaign",
      "discriminator": [
        50,
        40,
        49,
        11,
        157,
        220,
        229,
        192
      ]
    },
    {
      "name": "claim",
      "discriminator": [
        155,
        70,
        22,
        176,
        123,
        215,
        246,
        102
      ]
    },
    {
      "name": "outlet",
      "discriminator": [
        129,
        17,
        185,
        17,
        19,
        209,
        91,
        196
      ]
    },
    {
      "name": "photoSeen",
      "discriminator": [
        221,
        28,
        6,
        67,
        202,
        170,
        113,
        227
      ]
    }
  ],
  "events": [
    {
      "name": "captureStarted",
      "discriminator": [
        51,
        53,
        128,
        213,
        14,
        194,
        135,
        115
      ]
    },
    {
      "name": "claimFailed",
      "discriminator": [
        124,
        103,
        234,
        216,
        161,
        75,
        41,
        191
      ]
    },
    {
      "name": "claimPaid",
      "discriminator": [
        212,
        155,
        88,
        118,
        128,
        99,
        132,
        42
      ]
    },
    {
      "name": "claimPassed",
      "discriminator": [
        120,
        234,
        77,
        138,
        93,
        0,
        211,
        55
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "invalidThreshold",
      "msg": "Threshold must be between 1 and 3"
    },
    {
      "code": 6001,
      "name": "duplicateVerifierConfig",
      "msg": "Verifier keys must be distinct"
    },
    {
      "code": 6002,
      "name": "invalidParams",
      "msg": "Invalid campaign parameters"
    },
    {
      "code": 6003,
      "name": "wrongPeriod",
      "msg": "Period does not match the current period"
    },
    {
      "code": 6004,
      "name": "campaignNotStarted",
      "msg": "Campaign has not started"
    },
    {
      "code": 6005,
      "name": "campaignEnded",
      "msg": "Campaign has ended"
    },
    {
      "code": 6006,
      "name": "campaignActive",
      "msg": "Campaign is still active"
    },
    {
      "code": 6007,
      "name": "invalidState",
      "msg": "Claim is in the wrong state"
    },
    {
      "code": 6008,
      "name": "captureExpired",
      "msg": "Capture code expired; start a new capture"
    },
    {
      "code": 6009,
      "name": "badEd25519Instruction",
      "msg": "Malformed Ed25519 instruction"
    },
    {
      "code": 6010,
      "name": "badAttestation",
      "msg": "Attestation does not match this claim"
    },
    {
      "code": 6011,
      "name": "unknownVerifier",
      "msg": "Signer is not a registered verifier"
    },
    {
      "code": 6012,
      "name": "duplicateVerifier",
      "msg": "Verifier signed more than once"
    },
    {
      "code": 6013,
      "name": "quorumNotMet",
      "msg": "Not enough distinct verifier signatures"
    },
    {
      "code": 6014,
      "name": "challengeWindowOpen",
      "msg": "Challenge window is still open"
    },
    {
      "code": 6015,
      "name": "challengeWindowClosed",
      "msg": "Challenge window has closed"
    },
    {
      "code": 6016,
      "name": "unauthorized",
      "msg": "Unauthorized"
    },
    {
      "code": 6017,
      "name": "insufficientFunds",
      "msg": "Vault has insufficient funds"
    },
    {
      "code": 6018,
      "name": "disputeNotExpired",
      "msg": "Dispute has not timed out yet"
    },
    {
      "code": 6019,
      "name": "slotHashesUnavailable",
      "msg": "SlotHashes sysvar unavailable"
    }
  ],
  "types": [
    {
      "name": "campaign",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "sponsor",
            "type": "pubkey"
          },
          {
            "name": "campaignId",
            "type": "u64"
          },
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "specHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "verifiers",
            "docs": [
              "0 = model A, 1 = model B, 2 = human auditor"
            ],
            "type": {
              "array": [
                "pubkey",
                3
              ]
            }
          },
          {
            "name": "threshold",
            "type": "u8"
          },
          {
            "name": "rewardPerClaim",
            "type": "u64"
          },
          {
            "name": "minRivalShareBps",
            "type": "u16"
          },
          {
            "name": "startTs",
            "type": "i64"
          },
          {
            "name": "periodSecs",
            "type": "i64"
          },
          {
            "name": "numPeriods",
            "type": "u32"
          },
          {
            "name": "challengeSecs",
            "type": "i64"
          },
          {
            "name": "captureTtlSlots",
            "type": "u64"
          },
          {
            "name": "outlets",
            "type": "u32"
          },
          {
            "name": "claimsPaid",
            "type": "u32"
          },
          {
            "name": "totalPaid",
            "type": "u64"
          },
          {
            "name": "pendingClaims",
            "docs": [
              "Claims in Passed or Disputed state, i.e. rewards owed from the vault."
            ],
            "type": "u32"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "vaultBump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "captureStarted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "claim",
            "type": "pubkey"
          },
          {
            "name": "code",
            "type": {
              "array": [
                "u8",
                5
              ]
            }
          },
          {
            "name": "captureSlot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "claim",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "campaign",
            "type": "pubkey"
          },
          {
            "name": "outlet",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "period",
            "type": "u32"
          },
          {
            "name": "state",
            "type": {
              "defined": {
                "name": "claimState"
              }
            }
          },
          {
            "name": "code",
            "type": {
              "array": [
                "u8",
                5
              ]
            }
          },
          {
            "name": "captureSlot",
            "type": "u64"
          },
          {
            "name": "captureTs",
            "type": "i64"
          },
          {
            "name": "photoHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "rivalShareBps",
            "type": "u16"
          },
          {
            "name": "approvals",
            "type": "u8"
          },
          {
            "name": "rejections",
            "type": "u8"
          },
          {
            "name": "attestedTs",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "claimFailed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "claim",
            "type": "pubkey"
          },
          {
            "name": "rivalShareBps",
            "type": "u16"
          },
          {
            "name": "approvals",
            "type": "u8"
          },
          {
            "name": "rejections",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "claimPaid",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "claim",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "claimPassed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "claim",
            "type": "pubkey"
          },
          {
            "name": "rivalShareBps",
            "type": "u16"
          },
          {
            "name": "approvals",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "claimState",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "captured"
          },
          {
            "name": "passed"
          },
          {
            "name": "failed"
          },
          {
            "name": "disputed"
          },
          {
            "name": "paid"
          }
        ]
      }
    },
    {
      "name": "outlet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "campaign",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "coolerId",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "paidCount",
            "type": "u32"
          },
          {
            "name": "failedCount",
            "type": "u32"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "photoSeen",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "claim",
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    }
  ]
};
