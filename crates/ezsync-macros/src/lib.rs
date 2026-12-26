//! `#[derive(Collection)]`, re-exported by the `ezsync` crate. See `ezsync::Collection`.

use proc_macro::TokenStream;
use proc_macro2::Span;
use quote::quote;
use syn::{parse_macro_input, Data, DeriveInput, Error, Fields, LitStr};

/// Implements `ezsync::Collection` for a struct with named fields.
///
/// `#[ezsync(name = "todos")]` names the collection (default: the struct's name in
/// snake_case); `#[ezsync(key = "id")]` or `#[ezsync(key("a", "b"))]` names its primary key
/// fields (default: `id`). Each key field must exist on the struct.
#[proc_macro_derive(Collection, attributes(ezsync))]
pub fn derive_collection(input: TokenStream) -> TokenStream {
    let input = parse_macro_input!(input as DeriveInput);
    expand(&input)
        .unwrap_or_else(Error::into_compile_error)
        .into()
}

fn expand(input: &DeriveInput) -> Result<proc_macro2::TokenStream, Error> {
    let Data::Struct(data) = &input.data else {
        return Err(Error::new_spanned(
            input,
            "Collection can only be derived for a struct",
        ));
    };
    let Fields::Named(fields) = &data.fields else {
        return Err(Error::new_spanned(
            input,
            "Collection needs a struct with named fields",
        ));
    };
    let mut name = None;
    let mut key: Vec<LitStr> = Vec::new();
    for attr in input
        .attrs
        .iter()
        .filter(|attr| attr.path().is_ident("ezsync"))
    {
        attr.parse_nested_meta(|meta| {
            if meta.path.is_ident("name") {
                name = Some(meta.value()?.parse::<LitStr>()?);
            } else if meta.path.is_ident("key") && meta.input.peek(syn::Token![=]) {
                key = vec![meta.value()?.parse::<LitStr>()?];
            } else if meta.path.is_ident("key") {
                let content;
                syn::parenthesized!(content in meta.input);
                key = content
                    .parse_terminated(|input| input.parse::<LitStr>(), syn::Token![,])?
                    .into_iter()
                    .collect();
                if key.is_empty() {
                    return Err(meta.error("a key needs at least one field"));
                }
            } else {
                return Err(meta.error("expected `name` or `key`"));
            }
            Ok(())
        })?;
    }
    if key.is_empty() {
        key.push(LitStr::new("id", Span::call_site()));
    }
    let field_names: Vec<String> = fields
        .named
        .iter()
        .map(|field| serde_name(field).unwrap_or_else(|| field.ident.as_ref().unwrap().to_string()))
        .collect();
    for field in &key {
        if !field_names.contains(&field.value()) {
            return Err(Error::new_spanned(
                field,
                format!(
                    "the key field `{}` is not a field of this struct",
                    field.value()
                ),
            ));
        }
    }
    let name = name
        .map(|name| name.value())
        .unwrap_or_else(|| snake_case(&input.ident.to_string()));
    let ident = &input.ident;
    let (impl_generics, ty_generics, where_clause) = input.generics.split_for_impl();
    Ok(quote! {
        impl #impl_generics ::ezsync::Collection for #ident #ty_generics #where_clause {
            const NAME: &'static str = #name;
            const KEY: &'static [&'static str] = &[#(#key),*];
        }
    })
}

/// The name a `#[serde(rename = "...")]` gives a field, so keys match the serialized row.
fn serde_name(field: &syn::Field) -> Option<String> {
    let mut rename = None;
    for attr in field
        .attrs
        .iter()
        .filter(|attr| attr.path().is_ident("serde"))
    {
        let _ = attr.parse_nested_meta(|meta| {
            if meta.path.is_ident("rename") {
                rename = Some(meta.value()?.parse::<LitStr>()?.value());
            } else if meta.input.peek(syn::Token![=]) {
                meta.value()?.parse::<proc_macro2::TokenStream>()?;
            } else if meta.input.peek(syn::token::Paren) {
                let _content;
                syn::parenthesized!(_content in meta.input);
            }
            Ok(())
        });
    }
    rename
}

fn snake_case(name: &str) -> String {
    let mut out = String::new();
    for (index, c) in name.chars().enumerate() {
        if c.is_uppercase() {
            if index > 0 {
                out.push('_');
            }
            out.extend(c.to_lowercase());
        } else {
            out.push(c);
        }
    }
    out
}
