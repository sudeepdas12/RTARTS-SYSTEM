CREATE OR REPLACE FUNCTION public.audit_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_company_id uuid;
  v_new_json jsonb;
  v_old_json jsonb;
BEGIN
  v_new_json := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  v_old_json := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;

  v_company_id := CASE
    WHEN TG_TABLE_NAME = 'companies' AND TG_OP = 'DELETE' THEN NULL
    ELSE COALESCE(
      (v_new_json ->> 'company_id')::uuid,
      (v_old_json ->> 'company_id')::uuid,
      CASE WHEN TG_TABLE_NAME = 'companies' THEN
        COALESCE((v_new_json ->> 'id')::uuid, (v_old_json ->> 'id')::uuid)
      END
    )
  END;

  INSERT INTO public.audit_logs (
    user_id, action, table_name, record_id,
    old_value, new_value, action_time, company_id
  ) VALUES (
    auth.uid(),
    TG_OP,
    TG_TABLE_NAME,
    COALESCE(
      (v_new_json ->> 'id'),
      (v_old_json ->> 'id')
    ),
    v_old_json,
    v_new_json,
    NOW(),
    v_company_id
  );
  RETURN NULL;
END;
$$;