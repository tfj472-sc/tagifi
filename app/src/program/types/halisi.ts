/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/halisi.json`.
 */
export type Halisi = {
  "address": "BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq",
  "metadata": {
    "name": "halisi",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Halisi: NFC-chip backed proof of genuine ownership, stolen flags and USDC / M-Pesa resale"
  },
  "instructions": [
    {
      "name": "approveIssuer",
      "discriminator": [
        244,
        140,
        124,
        76,
        139,
        252,
        127,
        140
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "issuer",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  115,
                  115,
                  117,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "issuer.authority",
                "account": "issuer"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "approved",
          "type": "bool"
        }
      ]
    },
    {
      "name": "buyWithUsdc",
      "docs": [
        "`expected_price_usdc` is the price the buyer saw. It must equal the listing, so a seller cannot",
        "cancel and relist at a higher price ahead of an already signed purchase.",
        "Only within `sale.window_secs` of `list_for_sale`, and only by `sale.reserved_buyer` when one is set."
      ],
      "discriminator": [
        33,
        209,
        211,
        124,
        55,
        142,
        122,
        212
      ],
      "accounts": [
        {
          "name": "buyer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "item",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  116,
                  101,
                  109
                ]
              },
              {
                "kind": "account",
                "path": "item.chipHash",
                "account": "item"
              }
            ]
          }
        },
        {
          "name": "sale",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  97,
                  108,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "item"
              }
            ]
          }
        },
        {
          "name": "seller",
          "writable": true
        },
        {
          "name": "usdcMint"
        },
        {
          "name": "buyerUsdc",
          "writable": true
        },
        {
          "name": "sellerUsdc",
          "writable": true
        },
        {
          "name": "record",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  120,
                  102,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "item"
              },
              {
                "kind": "account",
                "path": "item.transferCount",
                "account": "item"
              }
            ]
          }
        },
        {
          "name": "instructions",
          "address": "Sysvar1nstructions1111111111111111111111111"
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
          "name": "expectedPriceUsdc",
          "type": "u64"
        }
      ]
    },
    {
      "name": "cancelSale",
      "discriminator": [
        82,
        137,
        56,
        136,
        94,
        9,
        205,
        10
      ],
      "accounts": [
        {
          "name": "seller",
          "writable": true,
          "signer": true
        },
        {
          "name": "sale",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  97,
                  108,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "sale.item",
                "account": "sale"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "completeMpesaSale",
      "docs": [
        "Only within `sale.window_secs` + MPESA_GRACE_SECS of `list_for_sale`, and only by",
        "`sale.reserved_buyer` when one is set."
      ],
      "discriminator": [
        231,
        69,
        217,
        72,
        206,
        183,
        18,
        83
      ],
      "accounts": [
        {
          "name": "buyer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "item",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  116,
                  101,
                  109
                ]
              },
              {
                "kind": "account",
                "path": "item.chipHash",
                "account": "item"
              }
            ]
          }
        },
        {
          "name": "sale",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  97,
                  108,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "item"
              }
            ]
          }
        },
        {
          "name": "seller",
          "writable": true
        },
        {
          "name": "receipt",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  101,
                  99,
                  101,
                  105,
                  112,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "receiptHash"
              }
            ]
          }
        },
        {
          "name": "record",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  120,
                  102,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "item"
              },
              {
                "kind": "account",
                "path": "item.transferCount",
                "account": "item"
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
          "name": "receiptHash",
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
      "name": "initConfig",
      "docs": [
        "Creates the singleton Config. Only the program's upgrade authority (the deployer) may call it,",
        "so nobody can front-run the deployment and install their own keys."
      ],
      "discriminator": [
        23,
        235,
        115,
        232,
        168,
        96,
        1,
        231
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "programData",
          "docs": [
            "This program's ProgramData account (upgradeable loader); its upgrade authority must sign."
          ],
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  156,
                  1,
                  137,
                  46,
                  101,
                  13,
                  88,
                  69,
                  167,
                  103,
                  53,
                  117,
                  146,
                  13,
                  65,
                  56,
                  228,
                  212,
                  209,
                  135,
                  57,
                  157,
                  35,
                  55,
                  221,
                  63,
                  178,
                  56,
                  120,
                  61,
                  174,
                  202
                ]
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                2,
                168,
                246,
                145,
                78,
                136,
                161,
                176,
                226,
                16,
                21,
                62,
                247,
                99,
                174,
                43,
                0,
                194,
                185,
                61,
                22,
                193,
                36,
                210,
                192,
                83,
                122,
                16,
                4,
                128,
                0,
                0
              ]
            }
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "tapVerifier",
          "type": "pubkey"
        },
        {
          "name": "paymentOracle",
          "type": "pubkey"
        },
        {
          "name": "usdcMint",
          "type": "pubkey"
        },
        {
          "name": "maxAttestationAgeSlots",
          "type": "u64"
        }
      ]
    },
    {
      "name": "listForSale",
      "docs": [
        "The seller arms a sale: needs a fresh Sell tap attestation (actor = the owner, counter newer than",
        "`last_counter`, which it consumes) earlier in the same transaction, so only someone holding the item",
        "can list it. Opens a tap-to-pay window of `window_secs` (SALE_WINDOW_SECS in person, or",
        "DELIVERY_WINDOW_SECS for a delivery) from `created_ts`. `reserved_buyer` = Pubkey::default() lets",
        "anyone pay; otherwise only that wallet can. An expired listing is reopened with `cancel_sale` +",
        "`list_for_sale` in one transaction, with a new Sell tap (the Sale PDA is closed, then created again)."
      ],
      "discriminator": [
        188,
        214,
        1,
        112,
        93,
        215,
        124,
        207
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "item",
          "docs": [
            "Mutable: the Sell tap's counter becomes `last_counter`."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  116,
                  101,
                  109
                ]
              },
              {
                "kind": "account",
                "path": "item.chipHash",
                "account": "item"
              }
            ]
          }
        },
        {
          "name": "sale",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  97,
                  108,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "item"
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
          "name": "priceUsdc",
          "type": "u64"
        },
        {
          "name": "priceKes",
          "type": "u64"
        },
        {
          "name": "windowSecs",
          "type": "i64"
        },
        {
          "name": "reservedBuyer",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "markRecovered",
      "discriminator": [
        147,
        111,
        19,
        199,
        249,
        202,
        136,
        197
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true
        },
        {
          "name": "item",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  116,
                  101,
                  109
                ]
              },
              {
                "kind": "account",
                "path": "item.chipHash",
                "account": "item"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "registerIssuer",
      "discriminator": [
        145,
        117,
        52,
        59,
        189,
        27,
        127,
        18
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true
        },
        {
          "name": "issuer",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  115,
                  115,
                  117,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "authority"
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
          "name": "name",
          "type": "string"
        }
      ]
    },
    {
      "name": "registerItem",
      "discriminator": [
        88,
        92,
        1,
        145,
        20,
        252,
        237,
        209
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "issuer",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  115,
                  115,
                  117,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              }
            ]
          }
        },
        {
          "name": "item",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  116,
                  101,
                  109
                ]
              },
              {
                "kind": "arg",
                "path": "chipHash"
              }
            ]
          }
        },
        {
          "name": "record",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  120,
                  102,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "item"
              },
              {
                "kind": "const",
                "value": [
                  0,
                  0,
                  0,
                  0
                ]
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
          "name": "chipHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "name",
          "type": "string"
        },
        {
          "name": "category",
          "type": "string"
        },
        {
          "name": "serialHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "initialOwner",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "reportStolen",
      "discriminator": [
        184,
        81,
        42,
        113,
        229,
        91,
        251,
        97
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true
        },
        {
          "name": "item",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  116,
                  101,
                  109
                ]
              },
              {
                "kind": "account",
                "path": "item.chipHash",
                "account": "item"
              }
            ]
          }
        },
        {
          "name": "sale",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  97,
                  108,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "item"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "reportHash",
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
      "name": "transferItem",
      "discriminator": [
        48,
        104,
        212,
        94,
        79,
        79,
        48,
        163
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "item",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  116,
                  101,
                  109
                ]
              },
              {
                "kind": "account",
                "path": "item.chipHash",
                "account": "item"
              }
            ]
          }
        },
        {
          "name": "sale",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  97,
                  108,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "item"
              }
            ]
          }
        },
        {
          "name": "record",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  120,
                  102,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "item"
              },
              {
                "kind": "account",
                "path": "item.transferCount",
                "account": "item"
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
          "name": "newOwner",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "updateConfig",
      "docs": [
        "Admin-only key rotation. `new_admin` must co-sign (it may be the current admin), so the admin",
        "role can never be handed to a key nobody controls."
      ],
      "discriminator": [
        29,
        158,
        252,
        191,
        10,
        83,
        219,
        99
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true
        },
        {
          "name": "newAdmin",
          "docs": [
            "The admin after this call; equal to `admin` for a plain key rotation."
          ],
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "tapVerifier",
          "type": "pubkey"
        },
        {
          "name": "paymentOracle",
          "type": "pubkey"
        },
        {
          "name": "usdcMint",
          "type": "pubkey"
        },
        {
          "name": "maxAttestationAgeSlots",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "issuer",
      "discriminator": [
        216,
        19,
        83,
        230,
        108,
        53,
        80,
        14
      ]
    },
    {
      "name": "item",
      "discriminator": [
        92,
        157,
        163,
        130,
        72,
        254,
        86,
        216
      ]
    },
    {
      "name": "receiptUsed",
      "discriminator": [
        143,
        21,
        251,
        75,
        166,
        7,
        163,
        137
      ]
    },
    {
      "name": "sale",
      "discriminator": [
        202,
        64,
        232,
        171,
        178,
        172,
        34,
        183
      ]
    },
    {
      "name": "transferRecord",
      "discriminator": [
        200,
        31,
        6,
        158,
        240,
        25,
        248,
        53
      ]
    }
  ],
  "events": [
    {
      "name": "configInitialized",
      "discriminator": [
        181,
        49,
        200,
        156,
        19,
        167,
        178,
        91
      ]
    },
    {
      "name": "configUpdated",
      "discriminator": [
        40,
        241,
        230,
        122,
        11,
        19,
        198,
        194
      ]
    },
    {
      "name": "issuerApproval",
      "discriminator": [
        105,
        126,
        1,
        57,
        51,
        186,
        166,
        108
      ]
    },
    {
      "name": "issuerRegistered",
      "discriminator": [
        98,
        108,
        156,
        224,
        9,
        0,
        195,
        21
      ]
    },
    {
      "name": "itemRecovered",
      "discriminator": [
        95,
        217,
        60,
        193,
        59,
        133,
        89,
        29
      ]
    },
    {
      "name": "itemRegistered",
      "discriminator": [
        212,
        48,
        51,
        91,
        71,
        14,
        217,
        44
      ]
    },
    {
      "name": "itemStolenReported",
      "discriminator": [
        60,
        244,
        11,
        122,
        86,
        71,
        89,
        127
      ]
    },
    {
      "name": "itemTransferred",
      "discriminator": [
        255,
        94,
        24,
        179,
        130,
        139,
        115,
        73
      ]
    },
    {
      "name": "saleCancelled",
      "discriminator": [
        195,
        89,
        204,
        252,
        127,
        227,
        69,
        28
      ]
    },
    {
      "name": "saleListed",
      "discriminator": [
        160,
        150,
        196,
        219,
        122,
        146,
        81,
        11
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "unauthorized",
      "msg": "Unauthorized"
    },
    {
      "code": 6001,
      "name": "issuerNotApproved",
      "msg": "Issuer is not approved"
    },
    {
      "code": 6002,
      "name": "itemStolen",
      "msg": "Item is reported stolen"
    },
    {
      "code": 6003,
      "name": "notOwner",
      "msg": "Signer is not the owner"
    },
    {
      "code": 6004,
      "name": "saleActive",
      "msg": "An active sale exists for this item"
    },
    {
      "code": 6005,
      "name": "noSale",
      "msg": "No sale for this item"
    },
    {
      "code": 6006,
      "name": "staleCounter",
      "msg": "Chip counter is not newer than the last seen counter"
    },
    {
      "code": 6007,
      "name": "staleAttestation",
      "msg": "Attestation is too old"
    },
    {
      "code": 6008,
      "name": "badEd25519Instruction",
      "msg": "Malformed Ed25519 instruction"
    },
    {
      "code": 6009,
      "name": "badAttestation",
      "msg": "Attestation does not match this request"
    },
    {
      "code": 6010,
      "name": "unknownVerifier",
      "msg": "Attestation was not signed by the configured key"
    },
    {
      "code": 6011,
      "name": "missingAttestation",
      "msg": "Required attestation is missing"
    },
    {
      "code": 6012,
      "name": "priceMismatch",
      "msg": "Payment does not match the listed price"
    },
    {
      "code": 6013,
      "name": "invalidParams",
      "msg": "Invalid parameters"
    },
    {
      "code": 6014,
      "name": "saleExpired",
      "msg": "The payment window has closed; the seller must reopen the sale"
    },
    {
      "code": 6015,
      "name": "invalidWindow",
      "msg": "The sale window must be SALE_WINDOW_SECS (in person) or DELIVERY_WINDOW_SECS (delivery)"
    },
    {
      "code": 6016,
      "name": "notReservedBuyer",
      "msg": "This sale is reserved for another buyer"
    }
  ],
  "types": [
    {
      "name": "config",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "tapVerifier",
            "type": "pubkey"
          },
          {
            "name": "paymentOracle",
            "type": "pubkey"
          },
          {
            "name": "usdcMint",
            "type": "pubkey"
          },
          {
            "name": "maxAttestationAgeSlots",
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "configInitialized",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "tapVerifier",
            "type": "pubkey"
          },
          {
            "name": "paymentOracle",
            "type": "pubkey"
          },
          {
            "name": "usdcMint",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "configUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "tapVerifier",
            "type": "pubkey"
          },
          {
            "name": "paymentOracle",
            "type": "pubkey"
          },
          {
            "name": "usdcMint",
            "type": "pubkey"
          },
          {
            "name": "maxAttestationAgeSlots",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "issuer",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "approved",
            "type": "bool"
          },
          {
            "name": "items",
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
      "name": "issuerApproval",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "approved",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "issuerRegistered",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "name",
            "type": "string"
          }
        ]
      }
    },
    {
      "name": "item",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "chipHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "issuer",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "status",
            "type": {
              "defined": {
                "name": "itemStatus"
              }
            }
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "category",
            "type": "string"
          },
          {
            "name": "serialHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "lastCounter",
            "type": "u32"
          },
          {
            "name": "transferCount",
            "type": "u32"
          },
          {
            "name": "registeredTs",
            "type": "i64"
          },
          {
            "name": "stolenTs",
            "type": "i64"
          },
          {
            "name": "stolenReportHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "itemRecovered",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "item",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "itemRegistered",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "item",
            "type": "pubkey"
          },
          {
            "name": "chipHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "issuer",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "category",
            "type": "string"
          }
        ]
      }
    },
    {
      "name": "itemStatus",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "active"
          },
          {
            "name": "stolen"
          }
        ]
      }
    },
    {
      "name": "itemStolenReported",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "item",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "reportHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "itemTransferred",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "item",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u32"
          },
          {
            "name": "from",
            "type": "pubkey"
          },
          {
            "name": "to",
            "type": "pubkey"
          },
          {
            "name": "kind",
            "type": {
              "defined": {
                "name": "transferKind"
              }
            }
          },
          {
            "name": "priceUsdc",
            "type": "u64"
          },
          {
            "name": "priceKes",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "receiptUsed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "buyer",
            "type": "pubkey"
          },
          {
            "name": "saleItem",
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "sale",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "item",
            "type": "pubkey"
          },
          {
            "name": "seller",
            "type": "pubkey"
          },
          {
            "name": "priceUsdc",
            "type": "u64"
          },
          {
            "name": "priceKes",
            "type": "u64"
          },
          {
            "name": "createdTs",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "windowSecs",
            "type": "i64"
          },
          {
            "name": "reservedBuyer",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "saleCancelled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "item",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "saleListed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "item",
            "type": "pubkey"
          },
          {
            "name": "seller",
            "type": "pubkey"
          },
          {
            "name": "priceUsdc",
            "type": "u64"
          },
          {
            "name": "priceKes",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "transferKind",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "register"
          },
          {
            "name": "gift"
          },
          {
            "name": "saleUsdc"
          },
          {
            "name": "saleMpesa"
          }
        ]
      }
    },
    {
      "name": "transferRecord",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "item",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u32"
          },
          {
            "name": "from",
            "type": "pubkey"
          },
          {
            "name": "to",
            "type": "pubkey"
          },
          {
            "name": "kind",
            "type": {
              "defined": {
                "name": "transferKind"
              }
            }
          },
          {
            "name": "priceUsdc",
            "type": "u64"
          },
          {
            "name": "priceKes",
            "type": "u64"
          },
          {
            "name": "ts",
            "type": "i64"
          },
          {
            "name": "slot",
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    }
  ],
  "constants": [
    {
      "name": "deliveryWindowSecs",
      "docs": [
        "Delivery window: a listing armed with this window (the item travels to the buyer, who scans the",
        "chip and pays on handover) can be paid within this many seconds of `list_for_sale`."
      ],
      "type": "i64",
      "value": "86400"
    },
    {
      "name": "mpesaGraceSecs",
      "docs": [
        "`complete_mpesa_sale` may land up to this long after the window closes: the API starts an M-Pesa",
        "payment (STK push) only inside the window, and the buyer needs time to approve it on the phone."
      ],
      "type": "i64",
      "value": "300"
    },
    {
      "name": "saleWindowSecs",
      "docs": [
        "In-person tap-to-pay window: a listing armed with this window can be paid only within this many",
        "seconds of `list_for_sale` (`Sale.created_ts`, chain clock). After that the owner reopens it with",
        "`cancel_sale` + `list_for_sale` (and a fresh Sell tap) in one transaction, which restarts the window."
      ],
      "type": "i64",
      "value": "600"
    }
  ]
};
