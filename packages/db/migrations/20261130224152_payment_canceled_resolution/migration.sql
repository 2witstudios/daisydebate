-- A payment Stripe ended canceled with no money moved resolves (ISSUE-1588):
-- the payment state CHECK gains the 'canceled' resolved basis. Added NOT VALID
-- so the deploy reads no stored row; the next folder validates it. It only
-- widens the predicate, so every stored row already satisfies it.
ALTER TABLE "billing_payment_observations" DROP CONSTRAINT "billing_payment_observations_state_check", ADD CONSTRAINT "billing_payment_observations_state_check" CHECK (coalesce(case "kind" when 'invoice' then case "state"->>'kind'
    when 'owed' then "state"-array['kind','reason']::text[]='{}'::jsonb and "state"->>'reason' in ('enumeration_unavailable','conflicting_evidence')
    when 'resolved' then "state"-array['kind','basis','paymentCount','lastPaymentId']::text[]='{}'::jsonb
      and "state"->>'basis'='enumeration_retained' and jsonb_typeof(("state"->'paymentCount'))='number'
  and (("state"->'paymentCount')#>>'{}') ~ '^[0-9]+$' and (("state"->'paymentCount')#>>'{}')::numeric<=9007199254740991
      and ("state"->>'paymentCount')::numeric>0 and ("state"->>'lastPaymentId') ~ '^inpay_[A-Za-z0-9_]+$' and length("state"->>'lastPaymentId')<=255
    else false end
    when 'payment' then case "state"->>'kind'
      when 'owed' then "state"-array['kind','reason','evidence']::text[]='{}'::jsonb
        and "state"->>'reason' in ('payment_unresolved','chronology_ambiguous','refund_required','conflicting_evidence')
        and jsonb_typeof(("state"->'evidence'))='object' and case ("state"->'evidence')->>'kind'
    when 'partial' then ("state"->'evidence')-array['kind','facts']::text[]='{}'::jsonb and jsonb_typeof((("state"->'evidence')->'facts'))='object' and (("state"->'evidence')->'facts')-array['status','paidAtSeconds','amountPaidMinor','charge','period']::text[]='{}'::jsonb
    and ((("state"->'evidence')->'facts')->'status'='null'::jsonb or (("state"->'evidence')->'facts')->>'status' in ('open','paid','canceled'))
    and ((("state"->'evidence')->'facts')->'paidAtSeconds'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'paidAtSeconds'))='number'
  and (((("state"->'evidence')->'facts')->'paidAtSeconds')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'facts')->'paidAtSeconds')#>>'{}')::numeric<=9007199254740)
    and ((("state"->'evidence')->'facts')->'amountPaidMinor'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'amountPaidMinor'))='number'
  and (((("state"->'evidence')->'facts')->'amountPaidMinor')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'facts')->'amountPaidMinor')#>>'{}')::numeric<=9007199254740991)
    and ((("state"->'evidence')->'facts')->'period'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'period'))='object'
  and ((("state"->'evidence')->'facts')->'period')-array['startsAt','endsAt']::text[]='{}'::jsonb
  and (((("state"->'evidence')->'facts')->'period')->>'startsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$' and (((("state"->'evidence')->'facts')->'period')->>'endsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
  and (((("state"->'evidence')->'facts')->'period')->>'startsAt')::timestamptz<(((("state"->'evidence')->'facts')->'period')->>'endsAt')::timestamptz)
    and case ((("state"->'evidence')->'facts')->'charge')->>'kind' when 'unresolved' then ((("state"->'evidence')->'facts')->'charge')='{"kind":"unresolved"}'::jsonb
      when 'observed' then ((("state"->'evidence')->'facts')->'charge')-array['kind','id','paid','capturedMinor','currency']::text[]='{}'::jsonb
        and jsonb_typeof(((("state"->'evidence')->'facts')->'charge')->'id')='string' and (((("state"->'evidence')->'facts')->'charge')->>'id') ~ '^ch_[A-Za-z0-9_]+$' and length(((("state"->'evidence')->'facts')->'charge')->>'id')<=255
        and (((("state"->'evidence')->'facts')->'charge')->'paid'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'charge')->'paid')='boolean')
        and (((("state"->'evidence')->'facts')->'charge')->'capturedMinor'='null'::jsonb or jsonb_typeof((((("state"->'evidence')->'facts')->'charge')->'capturedMinor'))='number'
  and ((((("state"->'evidence')->'facts')->'charge')->'capturedMinor')#>>'{}') ~ '^[0-9]+$' and ((((("state"->'evidence')->'facts')->'charge')->'capturedMinor')#>>'{}')::numeric<=9007199254740991)
        and (((("state"->'evidence')->'facts')->'charge')->'currency'='null'::jsonb or (jsonb_typeof(((("state"->'evidence')->'facts')->'charge')->'currency')='string' and (((("state"->'evidence')->'facts')->'charge')->>'currency') ~ '^[a-z]{3}$'))
      else false end
    when 'verified' then ("state"->'evidence')-array['kind','payment']::text[]='{}'::jsonb and jsonb_typeof((("state"->'evidence')->'payment'))='object' and "source"->>'kind'='purchase'
    and (("state"->'evidence')->'payment')->>'mode'="mode" and (("state"->'evidence')->'payment')->>'customerId'="vendor_customer_id"
    and (("state"->'evidence')->'payment')->>'invoiceId'="vendor_invoice_id" and (("state"->'evidence')->'payment')->>'invoicePaymentId'="vendor_invoice_payment_id"
    and (("state"->'evidence')->'payment')->>'vendorSubscriptionId'="source"->>'vendorSubscriptionId' and (("state"->'evidence')->'payment')->>'priceId'="source"->>'priceId'
    and jsonb_typeof(((("state"->'evidence')->'payment')->'paidAtSeconds'))='number'
  and (((("state"->'evidence')->'payment')->'paidAtSeconds')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'payment')->'paidAtSeconds')#>>'{}')::numeric<=9007199254740
    and (("state"->'evidence')->'payment')-array['mode','customerId','invoiceId','invoicePaymentId','vendorSubscriptionId','priceId','chargeId','amountMinor','currency','paidAtSeconds','period']::text[]='{}'::jsonb
    and jsonb_typeof((("state"->'evidence')->'payment')->'chargeId')='string' and ((("state"->'evidence')->'payment')->>'chargeId') ~ '^ch_[A-Za-z0-9_]+$' and length((("state"->'evidence')->'payment')->>'chargeId')<=255
    and jsonb_typeof(((("state"->'evidence')->'payment')->'amountMinor'))='number'
  and (((("state"->'evidence')->'payment')->'amountMinor')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'payment')->'amountMinor')#>>'{}')::numeric<=9007199254740991 and ((("state"->'evidence')->'payment')->>'amountMinor')::numeric>0
    and (("state"->'evidence')->'payment')->>'currency'='usd' and jsonb_typeof(((("state"->'evidence')->'payment')->'period'))='object'
  and ((("state"->'evidence')->'payment')->'period')-array['startsAt','endsAt']::text[]='{}'::jsonb
  and (((("state"->'evidence')->'payment')->'period')->>'startsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$' and (((("state"->'evidence')->'payment')->'period')->>'endsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
  and (((("state"->'evidence')->'payment')->'period')->>'startsAt')::timestamptz<(((("state"->'evidence')->'payment')->'period')->>'endsAt')::timestamptz
    when 'chronology' then ("state"->'evidence')-array['kind','proof','facts']::text[]='{}'::jsonb
      and (("state"->'evidence')->'proof')-array['mode','customerId','invoiceId','invoicePaymentId','vendorSubscriptionId','priceId','status','paidAtSeconds']::text[]='{}'::jsonb
      and "source"->>'kind'='purchase'
    and (("state"->'evidence')->'proof')->>'mode'="mode" and (("state"->'evidence')->'proof')->>'customerId'="vendor_customer_id"
    and (("state"->'evidence')->'proof')->>'invoiceId'="vendor_invoice_id" and (("state"->'evidence')->'proof')->>'invoicePaymentId'="vendor_invoice_payment_id"
    and (("state"->'evidence')->'proof')->>'vendorSubscriptionId'="source"->>'vendorSubscriptionId' and (("state"->'evidence')->'proof')->>'priceId'="source"->>'priceId'
    and jsonb_typeof(((("state"->'evidence')->'proof')->'paidAtSeconds'))='number'
  and (((("state"->'evidence')->'proof')->'paidAtSeconds')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'proof')->'paidAtSeconds')#>>'{}')::numeric<=9007199254740 and (("state"->'evidence')->'proof')->>'status'='paid' and to_timestamp(((("state"->'evidence')->'proof')->>'paidAtSeconds')::double precision)+interval '1 second'<="closed_at"
    and to_timestamp(((("state"->'evidence')->'proof')->>'paidAtSeconds')::double precision)<="observed_at"
      and jsonb_typeof((("state"->'evidence')->'facts'))='object' and (("state"->'evidence')->'facts')-array['status','paidAtSeconds','amountPaidMinor','charge','period']::text[]='{}'::jsonb
    and ((("state"->'evidence')->'facts')->'status'='null'::jsonb or (("state"->'evidence')->'facts')->>'status' in ('open','paid','canceled'))
    and ((("state"->'evidence')->'facts')->'paidAtSeconds'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'paidAtSeconds'))='number'
  and (((("state"->'evidence')->'facts')->'paidAtSeconds')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'facts')->'paidAtSeconds')#>>'{}')::numeric<=9007199254740)
    and ((("state"->'evidence')->'facts')->'amountPaidMinor'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'amountPaidMinor'))='number'
  and (((("state"->'evidence')->'facts')->'amountPaidMinor')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'facts')->'amountPaidMinor')#>>'{}')::numeric<=9007199254740991)
    and ((("state"->'evidence')->'facts')->'period'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'period'))='object'
  and ((("state"->'evidence')->'facts')->'period')-array['startsAt','endsAt']::text[]='{}'::jsonb
  and (((("state"->'evidence')->'facts')->'period')->>'startsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$' and (((("state"->'evidence')->'facts')->'period')->>'endsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
  and (((("state"->'evidence')->'facts')->'period')->>'startsAt')::timestamptz<(((("state"->'evidence')->'facts')->'period')->>'endsAt')::timestamptz)
    and case ((("state"->'evidence')->'facts')->'charge')->>'kind' when 'unresolved' then ((("state"->'evidence')->'facts')->'charge')='{"kind":"unresolved"}'::jsonb
      when 'observed' then ((("state"->'evidence')->'facts')->'charge')-array['kind','id','paid','capturedMinor','currency']::text[]='{}'::jsonb
        and jsonb_typeof(((("state"->'evidence')->'facts')->'charge')->'id')='string' and (((("state"->'evidence')->'facts')->'charge')->>'id') ~ '^ch_[A-Za-z0-9_]+$' and length(((("state"->'evidence')->'facts')->'charge')->>'id')<=255
        and (((("state"->'evidence')->'facts')->'charge')->'paid'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'charge')->'paid')='boolean')
        and (((("state"->'evidence')->'facts')->'charge')->'capturedMinor'='null'::jsonb or jsonb_typeof((((("state"->'evidence')->'facts')->'charge')->'capturedMinor'))='number'
  and ((((("state"->'evidence')->'facts')->'charge')->'capturedMinor')#>>'{}') ~ '^[0-9]+$' and ((((("state"->'evidence')->'facts')->'charge')->'capturedMinor')#>>'{}')::numeric<=9007199254740991)
        and (((("state"->'evidence')->'facts')->'charge')->'currency'='null'::jsonb or (jsonb_typeof(((("state"->'evidence')->'facts')->'charge')->'currency')='string' and (((("state"->'evidence')->'facts')->'charge')->>'currency') ~ '^[a-z]{3}$'))
      else false end and ("state"->'evidence')->'facts'->>'status'='paid'
      and ("state"->'evidence')->'facts'->'paidAtSeconds'=(("state"->'evidence')->'proof')->'paidAtSeconds'
    else false end and ("refund_action_id" is null or
          ("state"->>'reason'='conflicting_evidence' and ("state"->'evidence')->>'kind'='verified'))
      when 'resolved' then "refund_action_id" is null and "state"-array['kind','basis','evidence']::text[]='{}'::jsonb
        and jsonb_typeof(("state"->'evidence'))='object' and case ("state"->'evidence')->>'kind'
    when 'partial' then ("state"->'evidence')-array['kind','facts']::text[]='{}'::jsonb and jsonb_typeof((("state"->'evidence')->'facts'))='object' and (("state"->'evidence')->'facts')-array['status','paidAtSeconds','amountPaidMinor','charge','period']::text[]='{}'::jsonb
    and ((("state"->'evidence')->'facts')->'status'='null'::jsonb or (("state"->'evidence')->'facts')->>'status' in ('open','paid','canceled'))
    and ((("state"->'evidence')->'facts')->'paidAtSeconds'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'paidAtSeconds'))='number'
  and (((("state"->'evidence')->'facts')->'paidAtSeconds')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'facts')->'paidAtSeconds')#>>'{}')::numeric<=9007199254740)
    and ((("state"->'evidence')->'facts')->'amountPaidMinor'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'amountPaidMinor'))='number'
  and (((("state"->'evidence')->'facts')->'amountPaidMinor')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'facts')->'amountPaidMinor')#>>'{}')::numeric<=9007199254740991)
    and ((("state"->'evidence')->'facts')->'period'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'period'))='object'
  and ((("state"->'evidence')->'facts')->'period')-array['startsAt','endsAt']::text[]='{}'::jsonb
  and (((("state"->'evidence')->'facts')->'period')->>'startsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$' and (((("state"->'evidence')->'facts')->'period')->>'endsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
  and (((("state"->'evidence')->'facts')->'period')->>'startsAt')::timestamptz<(((("state"->'evidence')->'facts')->'period')->>'endsAt')::timestamptz)
    and case ((("state"->'evidence')->'facts')->'charge')->>'kind' when 'unresolved' then ((("state"->'evidence')->'facts')->'charge')='{"kind":"unresolved"}'::jsonb
      when 'observed' then ((("state"->'evidence')->'facts')->'charge')-array['kind','id','paid','capturedMinor','currency']::text[]='{}'::jsonb
        and jsonb_typeof(((("state"->'evidence')->'facts')->'charge')->'id')='string' and (((("state"->'evidence')->'facts')->'charge')->>'id') ~ '^ch_[A-Za-z0-9_]+$' and length(((("state"->'evidence')->'facts')->'charge')->>'id')<=255
        and (((("state"->'evidence')->'facts')->'charge')->'paid'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'charge')->'paid')='boolean')
        and (((("state"->'evidence')->'facts')->'charge')->'capturedMinor'='null'::jsonb or jsonb_typeof((((("state"->'evidence')->'facts')->'charge')->'capturedMinor'))='number'
  and ((((("state"->'evidence')->'facts')->'charge')->'capturedMinor')#>>'{}') ~ '^[0-9]+$' and ((((("state"->'evidence')->'facts')->'charge')->'capturedMinor')#>>'{}')::numeric<=9007199254740991)
        and (((("state"->'evidence')->'facts')->'charge')->'currency'='null'::jsonb or (jsonb_typeof(((("state"->'evidence')->'facts')->'charge')->'currency')='string' and (((("state"->'evidence')->'facts')->'charge')->>'currency') ~ '^[a-z]{3}$'))
      else false end
    when 'verified' then ("state"->'evidence')-array['kind','payment']::text[]='{}'::jsonb and jsonb_typeof((("state"->'evidence')->'payment'))='object' and "source"->>'kind'='purchase'
    and (("state"->'evidence')->'payment')->>'mode'="mode" and (("state"->'evidence')->'payment')->>'customerId'="vendor_customer_id"
    and (("state"->'evidence')->'payment')->>'invoiceId'="vendor_invoice_id" and (("state"->'evidence')->'payment')->>'invoicePaymentId'="vendor_invoice_payment_id"
    and (("state"->'evidence')->'payment')->>'vendorSubscriptionId'="source"->>'vendorSubscriptionId' and (("state"->'evidence')->'payment')->>'priceId'="source"->>'priceId'
    and jsonb_typeof(((("state"->'evidence')->'payment')->'paidAtSeconds'))='number'
  and (((("state"->'evidence')->'payment')->'paidAtSeconds')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'payment')->'paidAtSeconds')#>>'{}')::numeric<=9007199254740
    and (("state"->'evidence')->'payment')-array['mode','customerId','invoiceId','invoicePaymentId','vendorSubscriptionId','priceId','chargeId','amountMinor','currency','paidAtSeconds','period']::text[]='{}'::jsonb
    and jsonb_typeof((("state"->'evidence')->'payment')->'chargeId')='string' and ((("state"->'evidence')->'payment')->>'chargeId') ~ '^ch_[A-Za-z0-9_]+$' and length((("state"->'evidence')->'payment')->>'chargeId')<=255
    and jsonb_typeof(((("state"->'evidence')->'payment')->'amountMinor'))='number'
  and (((("state"->'evidence')->'payment')->'amountMinor')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'payment')->'amountMinor')#>>'{}')::numeric<=9007199254740991 and ((("state"->'evidence')->'payment')->>'amountMinor')::numeric>0
    and (("state"->'evidence')->'payment')->>'currency'='usd' and jsonb_typeof(((("state"->'evidence')->'payment')->'period'))='object'
  and ((("state"->'evidence')->'payment')->'period')-array['startsAt','endsAt']::text[]='{}'::jsonb
  and (((("state"->'evidence')->'payment')->'period')->>'startsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$' and (((("state"->'evidence')->'payment')->'period')->>'endsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
  and (((("state"->'evidence')->'payment')->'period')->>'startsAt')::timestamptz<(((("state"->'evidence')->'payment')->'period')->>'endsAt')::timestamptz
    when 'chronology' then ("state"->'evidence')-array['kind','proof','facts']::text[]='{}'::jsonb
      and (("state"->'evidence')->'proof')-array['mode','customerId','invoiceId','invoicePaymentId','vendorSubscriptionId','priceId','status','paidAtSeconds']::text[]='{}'::jsonb
      and "source"->>'kind'='purchase'
    and (("state"->'evidence')->'proof')->>'mode'="mode" and (("state"->'evidence')->'proof')->>'customerId'="vendor_customer_id"
    and (("state"->'evidence')->'proof')->>'invoiceId'="vendor_invoice_id" and (("state"->'evidence')->'proof')->>'invoicePaymentId'="vendor_invoice_payment_id"
    and (("state"->'evidence')->'proof')->>'vendorSubscriptionId'="source"->>'vendorSubscriptionId' and (("state"->'evidence')->'proof')->>'priceId'="source"->>'priceId'
    and jsonb_typeof(((("state"->'evidence')->'proof')->'paidAtSeconds'))='number'
  and (((("state"->'evidence')->'proof')->'paidAtSeconds')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'proof')->'paidAtSeconds')#>>'{}')::numeric<=9007199254740 and (("state"->'evidence')->'proof')->>'status'='paid' and to_timestamp(((("state"->'evidence')->'proof')->>'paidAtSeconds')::double precision)+interval '1 second'<="closed_at"
    and to_timestamp(((("state"->'evidence')->'proof')->>'paidAtSeconds')::double precision)<="observed_at"
      and jsonb_typeof((("state"->'evidence')->'facts'))='object' and (("state"->'evidence')->'facts')-array['status','paidAtSeconds','amountPaidMinor','charge','period']::text[]='{}'::jsonb
    and ((("state"->'evidence')->'facts')->'status'='null'::jsonb or (("state"->'evidence')->'facts')->>'status' in ('open','paid','canceled'))
    and ((("state"->'evidence')->'facts')->'paidAtSeconds'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'paidAtSeconds'))='number'
  and (((("state"->'evidence')->'facts')->'paidAtSeconds')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'facts')->'paidAtSeconds')#>>'{}')::numeric<=9007199254740)
    and ((("state"->'evidence')->'facts')->'amountPaidMinor'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'amountPaidMinor'))='number'
  and (((("state"->'evidence')->'facts')->'amountPaidMinor')#>>'{}') ~ '^[0-9]+$' and (((("state"->'evidence')->'facts')->'amountPaidMinor')#>>'{}')::numeric<=9007199254740991)
    and ((("state"->'evidence')->'facts')->'period'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'period'))='object'
  and ((("state"->'evidence')->'facts')->'period')-array['startsAt','endsAt']::text[]='{}'::jsonb
  and (((("state"->'evidence')->'facts')->'period')->>'startsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$' and (((("state"->'evidence')->'facts')->'period')->>'endsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
  and (((("state"->'evidence')->'facts')->'period')->>'startsAt')::timestamptz<(((("state"->'evidence')->'facts')->'period')->>'endsAt')::timestamptz)
    and case ((("state"->'evidence')->'facts')->'charge')->>'kind' when 'unresolved' then ((("state"->'evidence')->'facts')->'charge')='{"kind":"unresolved"}'::jsonb
      when 'observed' then ((("state"->'evidence')->'facts')->'charge')-array['kind','id','paid','capturedMinor','currency']::text[]='{}'::jsonb
        and jsonb_typeof(((("state"->'evidence')->'facts')->'charge')->'id')='string' and (((("state"->'evidence')->'facts')->'charge')->>'id') ~ '^ch_[A-Za-z0-9_]+$' and length(((("state"->'evidence')->'facts')->'charge')->>'id')<=255
        and (((("state"->'evidence')->'facts')->'charge')->'paid'='null'::jsonb or jsonb_typeof(((("state"->'evidence')->'facts')->'charge')->'paid')='boolean')
        and (((("state"->'evidence')->'facts')->'charge')->'capturedMinor'='null'::jsonb or jsonb_typeof((((("state"->'evidence')->'facts')->'charge')->'capturedMinor'))='number'
  and ((((("state"->'evidence')->'facts')->'charge')->'capturedMinor')#>>'{}') ~ '^[0-9]+$' and ((((("state"->'evidence')->'facts')->'charge')->'capturedMinor')#>>'{}')::numeric<=9007199254740991)
        and (((("state"->'evidence')->'facts')->'charge')->'currency'='null'::jsonb or (jsonb_typeof(((("state"->'evidence')->'facts')->'charge')->'currency')='string' and (((("state"->'evidence')->'facts')->'charge')->>'currency') ~ '^[a-z]{3}$'))
      else false end and ("state"->'evidence')->'facts'->>'status'='paid'
      and ("state"->'evidence')->'facts'->'paidAtSeconds'=(("state"->'evidence')->'proof')->'paidAtSeconds'
    else false end
        and case "state"->>'basis'
          when 'pre_closure' then case ("state"->'evidence')->>'kind' when 'chronology' then true
            when 'verified' then to_timestamp(((("state"->'evidence')->'payment')->>'paidAtSeconds')::double precision)+interval '1 second'<="closed_at"
    and to_timestamp(((("state"->'evidence')->'payment')->>'paidAtSeconds')::double precision)<="observed_at" else false end
          -- Stripe ended the payment canceled with no money moved (ISSUE-1588).
          when 'canceled' then ("state"->'evidence')->>'kind'='partial'
            and ("state"->'evidence')->'facts'->>'status'='canceled'
            and ("state"->'evidence')->'facts'->'paidAtSeconds'='null'::jsonb
            and coalesce(("state"->'evidence')->'facts'->>'amountPaidMinor','0')='0'
            and (("state"->'evidence')->'facts'->'charge'->>'kind'='unresolved'
              or (("state"->'evidence')->'facts'->'charge'->'paid' is distinct from 'true'::jsonb
                and coalesce(("state"->'evidence')->'facts'->'charge'->>'capturedMinor','0')='0'))
          else false end
      when 'refund-linked' then "refund_action_id" is not null and "state"-array['kind','payment']::text[]='{}'::jsonb
        and jsonb_typeof(("state"->'payment'))='object' and "source"->>'kind'='purchase'
    and ("state"->'payment')->>'mode'="mode" and ("state"->'payment')->>'customerId'="vendor_customer_id"
    and ("state"->'payment')->>'invoiceId'="vendor_invoice_id" and ("state"->'payment')->>'invoicePaymentId'="vendor_invoice_payment_id"
    and ("state"->'payment')->>'vendorSubscriptionId'="source"->>'vendorSubscriptionId' and ("state"->'payment')->>'priceId'="source"->>'priceId'
    and jsonb_typeof((("state"->'payment')->'paidAtSeconds'))='number'
  and ((("state"->'payment')->'paidAtSeconds')#>>'{}') ~ '^[0-9]+$' and ((("state"->'payment')->'paidAtSeconds')#>>'{}')::numeric<=9007199254740
    and ("state"->'payment')-array['mode','customerId','invoiceId','invoicePaymentId','vendorSubscriptionId','priceId','chargeId','amountMinor','currency','paidAtSeconds','period']::text[]='{}'::jsonb
    and jsonb_typeof(("state"->'payment')->'chargeId')='string' and (("state"->'payment')->>'chargeId') ~ '^ch_[A-Za-z0-9_]+$' and length(("state"->'payment')->>'chargeId')<=255
    and jsonb_typeof((("state"->'payment')->'amountMinor'))='number'
  and ((("state"->'payment')->'amountMinor')#>>'{}') ~ '^[0-9]+$' and ((("state"->'payment')->'amountMinor')#>>'{}')::numeric<=9007199254740991 and (("state"->'payment')->>'amountMinor')::numeric>0
    and ("state"->'payment')->>'currency'='usd' and jsonb_typeof((("state"->'payment')->'period'))='object'
  and (("state"->'payment')->'period')-array['startsAt','endsAt']::text[]='{}'::jsonb
  and ((("state"->'payment')->'period')->>'startsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$' and ((("state"->'payment')->'period')->>'endsAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
  and ((("state"->'payment')->'period')->>'startsAt')::timestamptz<((("state"->'payment')->'period')->>'endsAt')::timestamptz
        and to_timestamp(("state"->'payment'->>'paidAtSeconds')::double precision)<="observed_at"
      else false end else false end,false)) NOT VALID;
