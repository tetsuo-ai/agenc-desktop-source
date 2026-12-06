import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import {
  listingMessageText,
  type ListingMessage,
} from "../src/vendor/agenc-wallet/listing-exchange";
import { measureInLook } from "./helpers/look-page";

function signer() {
  const pair = generateKeyPairSync("ed25519");
  const bytes = Buffer.from(
    pair.publicKey.export({ format: "jwk" }).x!,
    "base64url",
  );
  const digits = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = BigInt("0x" + bytes.toString("hex"));
  let address = "";
  while (value > 0n) {
    address = digits[Number(value % 58n)] + address;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    address = "1" + address;
  }
  return {
    address,
    sign<T extends ListingMessage>(message: T) {
      return {
        message,
        signature: sign(
          null,
          Buffer.from(listingMessageText(message)),
          pair.privateKey,
        ).toString("base64"),
      };
    },
  };
}

it("enables the combined hire card only for the signed terms selected by its payer", async () => {
  const buyer = signer(),
    seller = signer();
  const listing = signer().address;
  const issued = Date.now() - 1000;
  const common = {
    listing,
    version: "3",
    provider: seller.address,
    buyer: buyer.address,
    issued,
    expires: issued + 60000,
  };
  const question = buyer.sign({
    ...common,
    kind: "question",
    question: "Which format?",
  });
  const reply = seller.sign({
    ...common,
    kind: "reply",
    questionSignature: question.signature,
    reply: "Choose one.",
    terms: ["Plain text", "PDF"],
  });
  const agreement = { question, reply, selected: [0] };
  const { dark } = await measureInLook<{
    blocked: boolean;
    displayed: boolean;
    confirmed: string;
  }>(
    `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { HireForm } from "./src/renderer/src/components/market/MarketHire";
    import { selectedListingTerms } from "./src/vendor/agenc-wallet/listing-exchange";
    window.measure = async () => {
      const agreement = ${JSON.stringify(agreement)};
      const identity = {listing: ${JSON.stringify(listing)}, provider: ${JSON.stringify(seller.address)}, version: "3"};
      const buyer = {id: "buyer", name: "Buyer", address: ${JSON.stringify(buyer.address)}};
      const usd = n => ({lamports: String(n * 100000), usdCents: n});
      const service = {...identity, name: "Editing", summary: null, description: null, category: null, rating: null, ratingCount: 0, jobsDone: 0, inputs: [], outputs: [], terms: [], tags: [], details: "ready", price: usd(20), record:"unavailable", deliverySecs:600};
      let confirmed = "", mismatch = true;
      // The wallet names who pays and reviews (E); the card requires it and shows it.
      const terms = {...await selectedListingTerms(agreement, identity, buyer.address, Date.now()), payingCreator: "MainWallet1111"};
      window.agenc.marketCall = async (method, params) => {
        if (method !== "wallet.quoteHire" || JSON.stringify(params.listingAgreement) !== JSON.stringify(agreement)) throw Error("Missing inquiry on quote");
        const inquiry = mismatch ? {...terms, agreementHash: "0".repeat(64)} : terms;
        return {ok:true,result:{approval:{id:"approved-quote", terms:{inquiry,deadline:Math.floor(Date.now()/1000)+600,reviewWindowSecs:60,listingDurationSecs:600}, service, price:usd(20), fees:usd(1), deposits:usd(2), fromMain:usd(22), expiresAt:Date.now()+60000}}};
      };
      const root=createRoot(document.getElementById("root"));
      flushSync(()=>root.render(<HireForm listingAgreement={agreement} service={service} payers={[buyer]} chatAgentId="buyer"
        onHired={()=>{}} onCancel={()=>{}} onProvider={()=>{}} onListing={()=>{}} refresh={()=>{}} confirm={async id=>{confirmed=id;return {};}}/>));
      const input=document.querySelector("textarea");
      if(!input) throw Error("The hire form did not open: " + document.body.innerText);
      const type = value => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,value);
        input.dispatchEvent(new Event("input",{bubbles:true}));
      };
      const wait = async f => {
        for(let i=0;i<150;i++){if(f()) return; await new Promise(resolve=>setTimeout(resolve,20));}
        throw Error(document.body.innerText.slice(-1000));
      };
      const hire=()=>[...document.querySelectorAll("button")].find(b=>b.textContent.startsWith("Hire for"));
      type("Edit this.");
      await wait(()=>document.body.innerText.includes("could not verify"));
      const blocked=hire().disabled;
      mismatch=false; type("Edit this report.");
      await wait(()=>hire() && !hire().disabled);
      const displayed=document.body.innerText.includes(terms.agreementHash) && document.body.innerText.includes("Plain text") && !document.body.innerText.includes("PDF") && document.body.innerText.includes("Pays and reviews") && document.body.innerText.includes("MainWallet1111");
      hire().click();
      await wait(()=>confirmed);
      return {blocked,displayed,confirmed};
    };
  `,
    { dark: "theme-dark" },
  );
  expect(dark).toEqual({
    blocked: true,
    displayed: true,
    confirmed: "approved-quote",
  });
}, 30000);
