import Foundation

/// Rows as the JSON text the engine stores. Dates are written as JavaScript writes them.
enum RowCoder {
    private static let milliseconds = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let seconds = Date.ISO8601FormatStyle()

    static func encode(_ row: some Encodable) throws -> String {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(milliseconds.format(date))
        }
        return String(decoding: try encoder.encode(KeepingNil.wrap(row)), as: UTF8.self)
    }

    static func decode<T: Decodable>(_ type: T.Type, from json: String) throws -> T {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            if let number = try? container.decode(Double.self) {
                return Date(timeIntervalSince1970: number / 1000)
            }
            let text = try container.decode(String.self)
            if let date = try? milliseconds.parse(text) { return date }
            if let date = try? seconds.parse(text) { return date }
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "\"\(text)\" is not an ISO 8601 date")
        }
        return try decoder.decode(type, from: Data(json.utf8))
    }
}

/// Encodes a value with `null` for each `nil` property. Swift leaves such a property out, and an
/// update without a field keeps the field's old value, so nobody could ever clear one.
private struct KeepingNil: Encodable {
    let value: any Encodable

    func encode(to encoder: Encoder) throws {
        try value.encode(to: KeepingNilEncoder(base: encoder))
    }

    /// The value for a container of `JSONEncoder`, which has its own ways to write some types.
    static func wrap(_ value: some Encodable) -> any Encodable {
        switch value {
        case is Date, is Data, is URL, is Decimal: value
        default: KeepingNil(value: value)
        }
    }
}

private struct KeepingNilEncoder: Encoder {
    let base: Encoder

    var codingPath: [CodingKey] { base.codingPath }
    var userInfo: [CodingUserInfoKey: Any] { base.userInfo }

    func container<Key: CodingKey>(keyedBy type: Key.Type) -> KeyedEncodingContainer<Key> {
        KeyedEncodingContainer(Keyed(base: base.container(keyedBy: type)))
    }

    func unkeyedContainer() -> UnkeyedEncodingContainer { Unkeyed(base: base.unkeyedContainer()) }

    func singleValueContainer() -> SingleValueEncodingContainer { Single(base: base.singleValueContainer()) }

    struct Keyed<Key: CodingKey>: KeyedEncodingContainerProtocol {
        var base: KeyedEncodingContainer<Key>

        var codingPath: [CodingKey] { base.codingPath }

        mutating func encodeNil(forKey key: Key) throws { try base.encodeNil(forKey: key) }

        mutating func encode<T: Encodable>(_ value: T, forKey key: Key) throws {
            try write(KeepingNil.wrap(value), key)
        }

        private mutating func write(_ value: some Encodable, _ key: Key) throws {
            try base.encode(value, forKey: key)
        }

        private mutating func writeOptional<T: Encodable>(_ value: T?, _ key: Key) throws {
            if let value { try encode(value, forKey: key) } else { try base.encodeNil(forKey: key) }
        }

        // The compiler calls these for optional properties; each has a default that skips `nil`.
        mutating func encodeIfPresent<T: Encodable>(_ value: T?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: Bool?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: String?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: Double?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: Float?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: Int?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: Int8?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: Int16?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: Int32?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: Int64?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: UInt?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: UInt8?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: UInt16?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: UInt32?, forKey key: Key) throws { try writeOptional(value, key) }
        mutating func encodeIfPresent(_ value: UInt64?, forKey key: Key) throws { try writeOptional(value, key) }

        mutating func nestedContainer<Nested: CodingKey>(
            keyedBy type: Nested.Type, forKey key: Key
        ) -> KeyedEncodingContainer<Nested> {
            KeyedEncodingContainer(KeepingNilEncoder.Keyed<Nested>(base: base.nestedContainer(keyedBy: type, forKey: key)))
        }

        mutating func nestedUnkeyedContainer(forKey key: Key) -> UnkeyedEncodingContainer {
            Unkeyed(base: base.nestedUnkeyedContainer(forKey: key))
        }

        mutating func superEncoder() -> Encoder { KeepingNilEncoder(base: base.superEncoder()) }

        mutating func superEncoder(forKey key: Key) -> Encoder {
            KeepingNilEncoder(base: base.superEncoder(forKey: key))
        }
    }

    struct Unkeyed: UnkeyedEncodingContainer {
        var base: UnkeyedEncodingContainer

        var codingPath: [CodingKey] { base.codingPath }
        var count: Int { base.count }

        mutating func encodeNil() throws { try base.encodeNil() }

        mutating func encode<T: Encodable>(_ value: T) throws { try write(KeepingNil.wrap(value)) }

        private mutating func write(_ value: some Encodable) throws { try base.encode(value) }

        mutating func nestedContainer<Nested: CodingKey>(keyedBy type: Nested.Type) -> KeyedEncodingContainer<Nested> {
            KeyedEncodingContainer(Keyed<Nested>(base: base.nestedContainer(keyedBy: type)))
        }

        mutating func nestedUnkeyedContainer() -> UnkeyedEncodingContainer {
            Unkeyed(base: base.nestedUnkeyedContainer())
        }

        mutating func superEncoder() -> Encoder { KeepingNilEncoder(base: base.superEncoder()) }
    }

    /// Holds one plain value, or an optional's: there is no property to keep a `nil` for.
    struct Single: SingleValueEncodingContainer {
        var base: SingleValueEncodingContainer

        var codingPath: [CodingKey] { base.codingPath }

        mutating func encodeNil() throws { try base.encodeNil() }
        mutating func encode(_ value: Bool) throws { try base.encode(value) }
        mutating func encode(_ value: String) throws { try base.encode(value) }
        mutating func encode(_ value: Double) throws { try base.encode(value) }
        mutating func encode(_ value: Float) throws { try base.encode(value) }
        mutating func encode(_ value: Int) throws { try base.encode(value) }
        mutating func encode(_ value: Int8) throws { try base.encode(value) }
        mutating func encode(_ value: Int16) throws { try base.encode(value) }
        mutating func encode(_ value: Int32) throws { try base.encode(value) }
        mutating func encode(_ value: Int64) throws { try base.encode(value) }
        mutating func encode(_ value: UInt) throws { try base.encode(value) }
        mutating func encode(_ value: UInt8) throws { try base.encode(value) }
        mutating func encode(_ value: UInt16) throws { try base.encode(value) }
        mutating func encode(_ value: UInt32) throws { try base.encode(value) }
        mutating func encode(_ value: UInt64) throws { try base.encode(value) }
        mutating func encode<T: Encodable>(_ value: T) throws { try write(KeepingNil.wrap(value)) }

        private mutating func write(_ value: some Encodable) throws { try base.encode(value) }
    }
}
