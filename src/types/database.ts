export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  __InternalSupabase: {
    PostgrestVersion: '17.1';
  };
  public: {
    Tables: {
      queue_public: {
        Row: {
          charging_started_at: string | null;
          display_name: string;
          first_name: string;
          id: string;
          join_seq: number;
          joined_at: string;
          last_name: string;
          planned_departure_at: string | null;
          queue_rank: number;
          status: string;
          updated_at: string;
        };
        Insert: {
          charging_started_at?: string | null;
          display_name: string;
          first_name: string;
          id: string;
          join_seq: number;
          joined_at: string;
          last_name: string;
          queue_rank?: number;
          planned_departure_at?: string | null;
          status: string;
          updated_at?: string;
        };
        Update: {
          charging_started_at?: string | null;
          display_name?: string;
          first_name?: string;
          id?: string;
          join_seq?: number;
          joined_at?: string;
          last_name?: string;
          queue_rank?: number;
          planned_departure_at?: string | null;
          status?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      admin_dashboard: { Args: Record<PropertyKey, never>; Returns: Json };
      admin_purge_history: { Args: Record<PropertyKey, never>; Returns: Json };
      admin_register_local: { Args: { p_user_id: string }; Returns: undefined };
      admin_list_users: { Args: { p_search?: string; p_status?: string }; Returns: Json };
      get_active_queue_contact_flags: { Args: Record<PropertyKey, never>; Returns: Json };
      get_queue_contact: { Args: { p_entry_id: string }; Returns: Json };
      update_my_phone: { Args: { p_phone: string }; Returns: Json };
      admin_remove_waiting: { Args: { p_entry_id: string; p_reason: string }; Returns: Json };
      admin_reorder_waiting: {
        Args: {
          p_entry_id: string;
          p_expected_position: number;
          p_expected_revision: number;
          p_new_position: number;
          p_reason: string;
        };
        Returns: Json;
      };
      admin_set_account_status: {
        Args: { p_reason?: string; p_status: string; p_user_id: string };
        Returns: Json;
      };
      admin_terminate_charging: { Args: { p_entry_id: string; p_reason: string }; Returns: Json };
      admin_user_history: { Args: { p_user_id: string }; Returns: Json };
      finish_charging: { Args: { p_request_id?: string }; Returns: Json };
      get_my_charging_history: {
        Args: {
          p_month?: number;
          p_page?: number;
          p_page_size?: number;
          p_year?: number;
        };
        Returns: Json;
      };
      get_my_access: { Args: Record<PropertyKey, never>; Returns: Json };
      get_my_active_session: { Args: Record<PropertyKey, never>; Returns: Json };
      can_read_queue: { Args: Record<PropertyKey, never>; Returns: boolean };
      get_my_dashboard: {
        Args: { p_month?: number; p_year?: number };
        Returns: Json;
      };
      get_my_profile: { Args: Record<PropertyKey, never>; Returns: Json };
      get_queue_snapshot: { Args: Record<PropertyKey, never>; Returns: Json };
      join_queue: { Args: { p_request_id?: string }; Returns: Json };
      leave_queue: { Args: { p_request_id?: string }; Returns: Json };
      request_account_deletion: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      start_charging: {
        Args: { p_planned_departure: string; p_request_id?: string };
        Returns: Json;
      };
      update_my_email: {
        Args: { p_email: string };
        Returns: Json;
      };
      update_my_name: {
        Args: { p_first_name: string; p_last_name: string };
        Returns: Json;
      };
      update_my_vehicle_plate: {
        Args: { p_vehicle_plate: string };
        Returns: Json;
      };
      validate_registration_input: {
        Args: {
          p_email: string;
          p_first_name: string;
          p_last_name: string;
          p_vehicle_plate: string;
          p_phone?: string;
        };
        Returns: Json;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};
