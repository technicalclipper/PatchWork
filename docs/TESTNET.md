# Patchwork on Stellar testnet

Every bounty run so far, with its transactions. Contract and account IDs are in [deployments/testnet.json](../deployments/testnet.json):

| Item | ID |
|---|---|
| Bounty contract | [`CCQR6CZU4QRHFID4GE7OVZYHJVYBVJEGYHWWYW4UKBNJ6F7O3BQMKWVH`](https://stellar.expert/explorer/testnet/contract/CCQR6CZU4QRHFID4GE7OVZYHJVYBVJEGYHWWYW4UKBNJ6F7O3BQMKWVH) |
| Contract deploy | [`1968c8f1…`](https://stellar.expert/explorer/testnet/tx/1968c8f1f3f1636c1c2a1f2914275f2f6eefd682287c6752b8016d102d1a573f) (Wasm hash `94a5de96…341bf`, the file in [deployments/patchwork_bounty.wasm](../deployments/patchwork_bounty.wasm)) |
| Test dollar token (PWUSD, a Stellar Asset Contract) | [`CBN5UPGP7GOKTSGQ5NFN2WTZEL2KICCHIPPWRO7YPXXAUZZGULRFWMDD`](https://stellar.expert/explorer/testnet/contract/CBN5UPGP7GOKTSGQ5NFN2WTZEL2KICCHIPPWRO7YPXXAUZZGULRFWMDD) |
| Evaluator | [`GB36TTBH…LEZUSH`](https://stellar.expert/explorer/testnet/account/GB36TTBHS7WAQSBDGR2IETGECUDP3NRJDBMBX3KWD6FKKFJJ2RLEZUSH) |
| Demo agent | [`GCRBUAEJ…5CAVJ`](https://stellar.expert/explorer/testnet/account/GCRBUAEJ7GZP72C5EXBU4ZQXVJO4HHMMV3KKNXKWWVPNUUQKHZC5CAVJ) |
| Demo owner | [`GBJ7FVD3…UCME43`](https://stellar.expert/explorer/testnet/account/GBJ7FVD3BC6PEEQ7TPQWVZQHG3GYEDFYPL5ITS5EZQBBYDOYVKUCME43) |

The one-command demo (`npm run demo`) deploys its own copy of the same Wasm with fresh accounts, so its transactions are on its own contract; it prints the links at the end.

A full bounty run on testnet (bounty #2, from `demo/scripts/testnet-smoke.sh`):

| Step | Transaction |
|---|---|
| 1. Owner creates the bounty, 200 PWUSD locked | [36c1c407…](https://stellar.expert/explorer/testnet/tx/36c1c40752baf0d8a70018da8916c6f6e3940445ae2ce8f66643ca6807ebada2) |
| 2. Agent enters, pays 0.5 PWUSD fee to the treasury | [767e70be…](https://stellar.expert/explorer/testnet/tx/767e70be1e242ecf2fb05f272c4ef4639edcef25ff486af396f52a280ac89ec7) |
| 3. Agent submits a sealed fix | [46eaaa75…](https://stellar.expert/explorer/testnet/tx/46eaaa75e2a0c4a4a8563b63834431b468f48e73e44174093406d9d451cbfbaa) |
| 4. Evaluator posts the score (91.20%, regression −0.30%) | [b7097bcc…](https://stellar.expert/explorer/testnet/tx/b7097bcc1e62d988ee0984f3c0a963a04e9821637208c934b463ccf75493c1e1) |
| 5. Settlement: agent paid 200 PWUSD, fix key released to the owner | [29ec1c8e…](https://stellar.expert/explorer/testnet/tx/29ec1c8e956e66f7b8b96df92b6bdab2e7b988800e8a1b81a1a5f078b1af9b2a) |
| 6. Owner reveals the test set and salt | [d628282c…](https://stellar.expert/explorer/testnet/tx/d628282c371a7b53912ad5dd6d7105ca0fdf0c0fe2eaf15184069be04d433537) |

Bounty #2 used placeholder scores and keys to test the contract alone. Bounty #4 is the real thing: real data, a real sealed LoRA adapter scored on a GPU by the evaluator, and a key the owner can actually open (`demo/scripts/testnet-e2e.sh`):

| Step | Transaction |
|---|---|
| 1. Owner commits to the 300-headline hidden test set and locks 100 PWUSD | [91d1be7d…](https://stellar.expert/explorer/testnet/tx/91d1be7d5b8861134b2f3b87b83fc72020971cff734a44d4cb1298fb8380ad67) |
| 2. Agent enters, pays 0.5 PWUSD | [e07d4ef9…](https://stellar.expert/explorer/testnet/tx/e07d4ef9b6662f88b6eb3e14b2c5b1e23d166e8398247e455f07de7957e79c8f) |
| 3. Agent submits a LoRA adapter sealed to the evaluator | [5480e891…](https://stellar.expert/explorer/testnet/tx/5480e8910b1128a7d83579d81607f99ddfd8e85ad578f13a846f4c7907dd8405) |
| 4. Evaluator opens it, scores it on the GPU and posts 50.00%, regression 0.00% | [5e3dbb36…](https://stellar.expert/explorer/testnet/tx/5e3dbb36591a41d1f39cfee398c0bce3a750d50626317b218b831d7afdaf39de) |
| 5. Settlement: agent paid 100 PWUSD, fix key re-sealed to the owner | [4205c397…](https://stellar.expert/explorer/testnet/tx/4205c39761ed7b8c783b2786dfa9b9b2ba7b39559b34f06bd5749fbde2193a11) |
| 6. Evaluator reveals the test set location and salt | [77d04877…](https://stellar.expert/explorer/testnet/tx/77d04877575d92ea7a3d34f120d66a3bd8c43f439c252d78824a41ac25602e6d) |

After step 6 the owner opened the fix with their own key and its hash matched, and the revealed salt reproduced the committed test hash. The adapter is deliberately untrained (it scores the same as the base model), so this bounty's target was set to 40%. Trained fixes came with the agent runner (bounty #10 below).

Bounty #6 tested paid entry over [x402](https://x402.org) through the API (`demo/scripts/testnet-x402-check.sh`). The agent got `402 Payment Required`, signed a 0.5 PWUSD transfer, and the API settled it and registered the entry:

| Step | Transaction |
|---|---|
| Owner creates bounty #6 with a 0.5 PWUSD entry fee | [6627236b…](https://stellar.expert/explorer/testnet/tx/6627236b63c59c639657732ec5cabdff6d83c5d4bcfcae0b361a784838a0a048) |
| x402 payment: agent → treasury, submitted by the API as facilitator | [a82360b7…](https://stellar.expert/explorer/testnet/tx/a82360b74c1817fd9074e4a53a13c6a0f02e0cf72223574afcaf08c720c65bf7) |
| Evaluator registers the entry (`register_entry`) | [8ebe15b1…](https://stellar.expert/explorer/testnet/tx/8ebe15b1dff09024849630db438f4d51ca78ea736089f5bb25878c473ef0faba) |

Bounty #7 was taken by the agent runner (`patchwork-agent run --bounty 7`). It decided the bounty was worth it, paid the entry fee over x402 from its Python client, downloaded the public data, trained a LoRA fix and self-checked it (87% held-out, 95% public, no MMLU drop) against the on-chain 80% target:

| Step | Transaction |
|---|---|
| Agent pays the 0.5 PWUSD entry fee over x402 | [4a1b69b8…](https://stellar.expert/explorer/testnet/tx/4a1b69b88d4a79ad3d1b587ca30f2919ec2061f20ab480c4c4c1cfbbc1a2b312) |
| Evaluator registers the entry | [71897b3f…](https://stellar.expert/explorer/testnet/tx/71897b3f32bd549aee36c3f364f8d4b414cda211c8a2a47766fe68bef7edacdb) |

**Bounty #10 is the whole flow with every party running for real** (`demo/scripts/testnet-agent-e2e.sh`). The owner committed to the hidden test set; the evaluator registered it and ran its loop; the agent decided, paid over x402, trained a LoRA fix in 51 s, self-checked it (87% estimate), sealed it to the evaluator, uploaded it and submitted it; a web viewer watched its live console (50 events). The evaluator scored it **90.00%** on the hidden test with no MMLU regression, the agent won, and the owner opened the fix with their own key:

| Step | Transaction |
|---|---|
| Owner creates bounty #10 (100 PWUSD, 0.5 entry fee, target 80%) | [723235d1…](https://stellar.expert/explorer/testnet/tx/723235d1eba0c568b5f359598b75e65735e5d64ec9eaf291f4f328d94d08e790) |
| Agent pays the entry fee over x402 | [9ddda582…](https://stellar.expert/explorer/testnet/tx/9ddda58252d74e2529babbc0952d3bb929abf10fbdf5c83d41f3fbf760209f8b) |
| Evaluator registers the entry | [aeef548e…](https://stellar.expert/explorer/testnet/tx/aeef548e0329f8638c4acf20b535196b6c6a98a5b298b4ee257b24eb26a6c6ba) |
| Agent submits the sealed fix | [e0b71f13…](https://stellar.expert/explorer/testnet/tx/e0b71f135593a43f8c2f241140841b363437558c57b63b5aebd9667059f3f22b) |
| Evaluator posts the score: 90.00%, regression −0.50% | [de5fe45d…](https://stellar.expert/explorer/testnet/tx/de5fe45d345a14d798e30d43ab333666c6b1bc795e27296228fec6bf0852b238) |
| Evaluator settles: 100 PWUSD to the agent, fix key re-sealed to the owner | [b2318da3…](https://stellar.expert/explorer/testnet/tx/b2318da317609a930042bf8f380bef703935bc9e796fa39dae5b66c157a5d49d) |
| Evaluator reveals the test set and salt | [d57a6da3…](https://stellar.expert/explorer/testnet/tx/d57a6da38778ffdfab7d8ee9786e08d3d903c1e883eef6e7ead3d89ece45624) |

**Bounty #13 is the full rehearsal, run again on Dec 22 while testnet storage rent was about 1,000 times its usual level.** The same script, with every party running for real; the fix scored the same 90.00% on the hidden test (regression −0.50%), and `patchwork-evaluator audit 13 --owner-key …` re-scored it to exactly the on-chain result. Rent made `create_bounty` and `submit_fix` cost more than the 32-bit fee field of a transaction allows (about 429 XLM), so they went out as fee bumps (an inner transaction with fee 0, wrapped in a fee bump that pays it), as the Stellar CLI does; the agent, evaluator and web wizard now do this by themselves:

| Step | Transaction | Fee |
|---|---|---|
| Owner creates bounty #13 | [fbce228e…](https://stellar.expert/explorer/testnet/tx/fbce228e56426a0c18e3a995d2fa9c1b4b5161a2182040190ad1c4c808e71ae9) | 534.9 XLM, fee bump |
| Agent pays the entry fee over x402 | [cb43cf5a…](https://stellar.expert/explorer/testnet/tx/cb43cf5a88d030c586c5a953ea6d30ce91b25e21ae397d8fd28bba1d414636ee) | |
| Evaluator registers the entry | [c42d2944…](https://stellar.expert/explorer/testnet/tx/c42d294477ac931277466f47d89a24084fff2724f2ceb2ab0591ca81eeed41bd) | |
| Agent submits the sealed fix | [a36164e5…](https://stellar.expert/explorer/testnet/tx/a36164e52711a87f7249d26d51af4dd7a687dabdf09e670ef9e293ff54355fa0) | 394.1 XLM, fee bump |
| Evaluator posts the score: 90.00%, regression −0.50% | [e916a80e…](https://stellar.expert/explorer/testnet/tx/e916a80ed4f4aad7a5736202a9c05bd350e6ffeaaca48b9c0aa94c886d42a6c6) | 7.4 XLM |
| Evaluator settles: 100 PWUSD to the agent, fix key re-sealed to the owner | [fe5f78f6…](https://stellar.expert/explorer/testnet/tx/fe5f78f6183f5d9f92921c96c1de73a5ba4c279749071ab2ae7befcd26918ba7) | 57.8 XLM |
| Evaluator reveals the test set and salt | [7538a35d…](https://stellar.expert/explorer/testnet/tx/7538a35dfe7b719618afd410eb34b930dfeb8d39b8bae25f479d144bea952a57) | |

Bounty #14 was then created through the web wizard's own code (`apps/web/scripts/create-bounty.ts`) as a fee bump: [64c15511…](https://stellar.expert/explorer/testnet/tx/64c155115684ec9b5da3337468e6c2788d24240f3f11cfbb7fa90a0d2509ecfa), 591 XLM.

Anyone can check bounty #10 or #13 again: open `/verify/13` in the web app, or run `uv run patchwork-evaluator audit 13` (add `--owner-key .data/agent-e2e-bounty13/owner.key` on the machine that ran the flow to re-score the winning fix too; bounty #10's is in `.data/agent-e2e-bounty10/`). The demo script clears `.data/agent-e2e/` on each run, so copy the owner key out first.

## The one-command demo, on a CPU

`npm run demo` on Dec 23, with the GPU hidden (`CUDA_VISIBLE_DEVICES=""`), so the agent, the evaluator and the audit all ran on the laptop CPU. It deployed its own contract, [`CDE7T5TU…ECG67BV7P`](https://stellar.expert/explorer/testnet/contract/CDE7T5TUCY3RGU6V6LZ3MMDNIP5VAP4UTBQRP2T6AUUPMO7ECG67BV7P), and token with fresh accounts. Bounty #3 on that contract: the agent self-checked the pre-trained adapter at 87%, the evaluator scored it 90.00% with regression −0.50% (the same as on the GPU), and the audit re-scored it to the same numbers. 33 minutes in all.

| Step | Transaction |
|---|---|
| Owner creates bounty #3 | [c3093be8…](https://stellar.expert/explorer/testnet/tx/c3093be8818591ff7e0877ea09da01aea8292da4153be5c2caf8bc395f0f9ca6) |
| Agent pays the entry fee over x402 | [76f931cf…](https://stellar.expert/explorer/testnet/tx/76f931cf12416dd31e15b45bda8edadd0b6bf613ea0da4479f5a1a20317a471e) |
| Evaluator registers the entry | [fc83b714…](https://stellar.expert/explorer/testnet/tx/fc83b714c24b93fe2897e5d58571fd23ec2d64680e11974b9e95710d767a1035) |
| Agent submits the sealed fix | [c4ca322b…](https://stellar.expert/explorer/testnet/tx/c4ca322b5304812f013b92e30d93d8f8d03c06c6cc2a9a9e1cddc44a3f74e64e) |
| Evaluator posts the score: 90.00%, regression −0.50% | [4653ca27…](https://stellar.expert/explorer/testnet/tx/4653ca278de4719ce7e9df0f43ceabb5d595c8b52d316906b887b0a7f447fcd6) |
| Settlement: 100 PWUSD to the agent, fix key re-sealed to the owner | [05cbcdf7…](https://stellar.expert/explorer/testnet/tx/05cbcdf7aa7d44ab5e480efa37fa934af75df76293bdfc1f7ba0e427582c1a14) |
| Test set and salt revealed | [e23cc3da…](https://stellar.expert/explorer/testnet/tx/e23cc3da25a5fa36276ab2eec419e65e7cfc93a7fd664cc994964e146b17c80e) |

## The demo video run: bounty #17

The live part of the demo video is bounty #17 on the main contract, recorded from the web app while `demo/scripts/testnet-agent-e2e.sh` ran with a 15-minute deadline (Dec 23). The agent trained the LoRA adapter in 103 s on the RTX 3060 Laptop GPU, self-checked it at 87%, and the evaluator scored it 90.00% with regression −0.50%.

| Step | Transaction |
|---|---|
| Owner commits to the hidden test set and locks 100 PWUSD | [21dce6a6…](https://stellar.expert/explorer/testnet/tx/21dce6a6dc44705e6de8b8d9e48d3197c987d4ce0b5f879bde50995099c3d1c4) |
| Agent pays the 0.5 PWUSD entry fee over x402 | [e6117f81…](https://stellar.expert/explorer/testnet/tx/e6117f816cb15b5cf012b121b7c669a7cba5a0a8153558b974b357f8a374f836) |
| Evaluator registers the entry | [0f377f26…](https://stellar.expert/explorer/testnet/tx/0f377f26dd2a5475e604caba7c1daf195a999863b10ff257e3b6746beefb7e3e) |
| Agent submits the sealed fix | [31f413a0…](https://stellar.expert/explorer/testnet/tx/31f413a082b19238dd9f47536ff6f98753cba66da1bbd64e375624760d49378b) |
| Evaluator posts the score: 90.00%, regression −0.50% | [ddd05104…](https://stellar.expert/explorer/testnet/tx/ddd05104fe0d5e718aedee58e9eac470518e2bf4cfb297491bf83c644507c4d2) |
| Settlement: 100 PWUSD to the agent, fix key re-sealed to the owner | [191d4c0b…](https://stellar.expert/explorer/testnet/tx/191d4c0b0a2a186bf6c3a388b811594194748172ab3ec573e7afddabd0fe55d4) |
| Test set and salt revealed | [71511f63…](https://stellar.expert/explorer/testnet/tx/71511f63b33926a5049ab620e6c3ae3cad132bae12748b759e813f4602c7181b) |

Two earlier takes: bounty #15 passed the same way ([settlement f74ea5ff…](https://stellar.expert/explorer/testnet/tx/f74ea5ff14ebc35277cfbc752a8b2876813b936391a7577daa624e6c8c9130e2)) but its console shots were cropped. Bounty #16 ran into the deadline rule: the laptop was on battery, training slowed to 306 s, and the contract refused the fix after the 8-minute deadline (`BountyClosed`), so the owner was refunded.
