-- Allow reconciliation full-settlement within RECONCILIATION_TOLERANCE_NPR (0.50 NPR)
-- in BEFORE INSERT/UPDATE payable calculation triggers so ConnectIPS / Pumori 0.01-0.50 NPR
-- rounding differences stay Paid with remaining_amount = 0 instead of being overwritten back to Partial.

CREATE OR REPLACE FUNCTION public.calc_interest_payable_safe()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  -- Preserve manual or imported tax overrides
  IF NEW.is_tax_manual IS TRUE THEN
    IF NEW.tax_amount IS NULL THEN
      NEW.tax_amount := 0.00;
    END IF;
  ELSE
    IF (NEW.tax_amount IS NULL OR NEW.tax_amount = 0) AND (NEW.tax_rate IS NOT NULL OR NEW.tds_rate IS NOT NULL) THEN
      NEW.tax_amount := round(COALESCE(NEW.gross_interest, 0) * COALESCE(NEW.tax_rate, NEW.tds_rate, 0), 2);
    END IF;
  END IF;

  NEW.net_payable := round(COALESCE(NEW.gross_interest, 0) - COALESCE(NEW.tax_amount, 0), 2);

  IF NEW.payment_status = 'Paid'::public.payment_status
     AND COALESCE(NEW.paid_amount, 0) > 0
     AND (COALESCE(NEW.net_payable, 0) - COALESCE(NEW.paid_amount, 0)) <= 0.50 THEN
    NEW.remaining_amount := 0;
    NEW.payment_status := 'Paid';
  ELSE
    NEW.remaining_amount := GREATEST(0, round(COALESCE(NEW.net_payable, 0) - COALESCE(NEW.paid_amount, 0), 2));
    IF COALESCE(NEW.paid_amount, 0) >= NEW.net_payable AND NEW.net_payable > 0 THEN
      NEW.payment_status := 'Paid';
    ELSIF COALESCE(NEW.paid_amount, 0) > 0 THEN
      NEW.payment_status := 'Partial';
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.calc_dividend_payable_safe()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  v_bonus_deduction numeric := 0;
BEGIN
  -- Do not rewrite settled math on Paid/Partial rows; only refresh remaining_amount/status if paid_amount changed
  IF TG_OP = 'UPDATE' AND OLD.payment_status IS NOT NULL AND OLD.payment_status::text <> 'Pending' THEN
    IF NEW.paid_amount IS DISTINCT FROM OLD.paid_amount OR NEW.payment_status IS DISTINCT FROM OLD.payment_status THEN
      IF NEW.payment_status = 'Paid'::public.payment_status
         AND COALESCE(NEW.paid_amount, 0) > 0
         AND (COALESCE(NEW.net_payable, 0) - COALESCE(NEW.paid_amount, 0)) <= 0.50 THEN
        NEW.remaining_amount := 0;
        NEW.payment_status := 'Paid';
      ELSE
        NEW.remaining_amount := GREATEST(0, round(COALESCE(NEW.net_payable, 0) - COALESCE(NEW.paid_amount, 0), 2));
        IF COALESCE(NEW.paid_amount, 0) >= NEW.net_payable AND NEW.net_payable > 0 THEN
          NEW.payment_status := 'Paid';
        ELSIF COALESCE(NEW.paid_amount, 0) > 0 THEN
          NEW.payment_status := 'Partial';
        END IF;
      END IF;
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  IF NEW.gross_dividend IS NULL OR NEW.gross_dividend = 0 THEN
    IF NEW.shares_held IS NOT NULL AND NEW.dividend_rate IS NOT NULL THEN
      NEW.gross_dividend := round(COALESCE(NEW.shares_held, 0) * COALESCE(NEW.dividend_rate, 0), 2);
    END IF;
  END IF;

  IF COALESCE(NEW.bonus_tax_mode, 'CASH_ADJUSTED') = 'CASH_ADJUSTED' THEN
    v_bonus_deduction := COALESCE(NEW.bonus_tax, 0);
  END IF;

  IF NEW.is_tax_manual IS TRUE THEN
    IF NEW.tax_amount IS NULL THEN
      NEW.tax_amount := 0.00;
    END IF;
  ELSIF COALESCE(NEW.payee_classification, 'UNCLASSIFIED') = 'UNCLASSIFIED' THEN
    NEW.tax_amount := 0.00;
  ELSE
    IF (NEW.tax_amount IS NULL OR NEW.tax_amount = 0) AND (NEW.tax_rate IS NOT NULL OR NEW.tds_rate IS NOT NULL) THEN
      NEW.tax_amount := round(COALESCE(NEW.gross_dividend, 0) * COALESCE(NEW.tax_rate, NEW.tds_rate, 0), 2);
    END IF;
  END IF;

  NEW.net_payable := GREATEST(0, round(COALESCE(NEW.gross_dividend, 0) - COALESCE(NEW.tax_amount, 0) - v_bonus_deduction, 2));

  IF NEW.payment_status = 'Paid'::public.payment_status
     AND COALESCE(NEW.paid_amount, 0) > 0
     AND (COALESCE(NEW.net_payable, 0) - COALESCE(NEW.paid_amount, 0)) <= 0.50 THEN
    NEW.remaining_amount := 0;
    NEW.payment_status := 'Paid';
  ELSE
    NEW.remaining_amount := GREATEST(0, round(COALESCE(NEW.net_payable, 0) - COALESCE(NEW.paid_amount, 0), 2));
    IF COALESCE(NEW.paid_amount, 0) >= NEW.net_payable AND NEW.net_payable > 0 THEN
      NEW.payment_status := 'Paid';
    ELSIF COALESCE(NEW.paid_amount, 0) > 0 THEN
      NEW.payment_status := 'Partial';
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;
