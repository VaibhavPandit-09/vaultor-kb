//! Bridge the portable GitHub provider to an Android-owned, synchronous HTTPS operation.
use jni::{
    objects::{JByteArray, JObject, JValue},
    JNIEnv,
};
use vaultor_next::synced_library_github::{GraphqlHttp, HttpError, HttpResponse};

pub(crate) struct AndroidGraphqlHttp<'a, 'local> {
    pub(crate) env: &'a mut JNIEnv<'local>,
    pub(crate) transport: &'a JObject<'local>,
}

impl GraphqlHttp for AndroidGraphqlHttp<'_, '_> {
    fn post(&mut self, json: &[u8], max_response: usize) -> Result<HttpResponse, HttpError> {
        let limit = i32::try_from(max_response).map_err(|_| HttpError::Limit)?;
        let result: jni::errors::Result<Option<Vec<u8>>> = self.env.with_local_frame(8, |env| {
            let body = JObject::from(env.byte_array_from_slice(json)?);
            let reply = env
                .call_method(
                    self.transport,
                    "post",
                    "([BI)[B",
                    &[JValue::Object(&body), JValue::Int(limit)],
                )?
                .l()?;
            if reply.is_null() {
                return Ok(None);
            }
            let wire = JByteArray::from(reply);
            if i64::from(env.get_array_length(&wire)?) > i64::from(limit) + 2 {
                return Ok(Some(Vec::new()));
            }
            env.convert_byte_array(wire).map(Some)
        });
        if self.env.exception_check().unwrap_or(false) {
            // Java exception strings may carry network details. Return a generic failure.
            let _ = self.env.exception_clear();
            return Err(HttpError::Interrupted);
        }
        let wire = result
            .map_err(|_| HttpError::Interrupted)?
            .ok_or(HttpError::Interrupted)?;
        match wire.as_slice() {
            [] => Err(HttpError::Limit),
            [high, low, body @ ..] => {
                let status = u16::from_be_bytes([*high, *low]);
                if !(100..=599).contains(&status) {
                    return Err(HttpError::Interrupted);
                }
                Ok(HttpResponse { status, body: body.to_vec() })
            }
            _ => Err(HttpError::Interrupted),
        }
    }
}
