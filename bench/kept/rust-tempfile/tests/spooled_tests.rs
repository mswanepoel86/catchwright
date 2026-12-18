#![deny(rust_2018_idioms)]

use std::io::{IoSlice, Read, Seek, SeekFrom, Write};

use tempfile::{spooled_tempfile, SpooledTempFile};

/// Reads every byte of the spooled file from the start, leaving the cursor at the end.
fn read_all(t: &mut SpooledTempFile) -> Vec<u8> {
    let mut buf = Vec::new();
    t.seek(SeekFrom::Start(0)).unwrap();
    t.read_to_end(&mut buf).unwrap();
    buf
}

/// Checks the spooled file has rolled over to disk and returns the length and
/// bytes of the real file, read back through the file handle.
fn disk_contents(mut t: SpooledTempFile) -> (u64, Vec<u8>) {
    assert!(t.is_rolled(), "expected the data to be on disk");
    let len = t.seek(SeekFrom::End(0)).unwrap();
    let bytes = read_all(&mut t);
    (len, bytes)
}

#[test]
fn set_len_equal_to_max_size_stays_in_memory() {
    let mut t = spooled_tempfile(10);
    assert_eq!(t.write(b"abc").unwrap(), 3);

    t.set_len(10).unwrap();
    assert!(!t.is_rolled());
    assert_eq!(read_all(&mut t), b"abc\0\0\0\0\0\0\0".to_vec());

    assert!(!t.is_rolled());
    assert_eq!(t.seek(SeekFrom::End(0)).unwrap(), 10);
}

#[test]
fn set_len_one_past_max_size_rolls_over_to_disk_and_keeps_data() {
    let mut t = spooled_tempfile(10);
    assert_eq!(t.write(b"abc").unwrap(), 3);

    t.set_len(11).unwrap();
    assert!(t.is_rolled());
    // The cursor position survives the rollover.
    assert_eq!(t.stream_position().unwrap(), 3);
    assert_eq!(read_all(&mut t), b"abc\0\0\0\0\0\0\0\0".to_vec());

    let (len, bytes) = disk_contents(t);
    assert_eq!(len, 11);
    assert_eq!(bytes, b"abc\0\0\0\0\0\0\0\0".to_vec());
}

#[test]
fn set_len_shrinking_below_max_size_stays_in_memory() {
    let mut t = spooled_tempfile(10);
    assert_eq!(t.write(b"abcdefghij").unwrap(), 10);
    assert!(!t.is_rolled());

    t.set_len(4).unwrap();
    assert!(!t.is_rolled());
    assert_eq!(read_all(&mut t), b"abcd".to_vec());
}

#[test]
fn set_len_with_zero_max_size_rolls_for_any_nonzero_length() {
    let mut t = spooled_tempfile(0);
    t.set_len(0).unwrap();
    assert!(!t.is_rolled());

    t.set_len(1).unwrap();
    assert!(t.is_rolled());
    let (len, bytes) = disk_contents(t);
    assert_eq!(len, 1);
    assert_eq!(bytes, vec![0u8]);
}

#[test]
fn set_len_after_rollover_resizes_the_file_on_disk() {
    let mut t = spooled_tempfile(4);
    assert_eq!(t.write(b"abcdef").unwrap(), 6);
    assert!(t.is_rolled());

    // Shrinking below max_size keeps the file on disk.
    t.set_len(2).unwrap();
    assert!(t.is_rolled());
    let (len, bytes) = disk_contents(t);
    assert_eq!(len, 2);
    assert_eq!(bytes, b"ab".to_vec());
}

#[test]
fn write_exactly_max_size_stays_in_memory_and_one_more_byte_rolls() {
    let mut t = spooled_tempfile(8);
    assert_eq!(t.write(b"abcdefgh").unwrap(), 8);
    assert!(!t.is_rolled());

    assert_eq!(t.write(b"i").unwrap(), 1);
    assert!(t.is_rolled());

    let (len, bytes) = disk_contents(t);
    assert_eq!(len, 9);
    assert_eq!(bytes, b"abcdefghi".to_vec());
}

#[test]
fn write_counts_cursor_position_not_buffer_length_for_rollover() {
    let mut t = spooled_tempfile(8);
    assert_eq!(t.write(b"abcdefgh").unwrap(), 8);
    // Overwriting in place below max_size does not roll.
    t.seek(SeekFrom::Start(2)).unwrap();
    assert_eq!(t.write(b"XY").unwrap(), 2);
    assert!(!t.is_rolled());
    assert_eq!(read_all(&mut t), b"abXYefgh".to_vec());

    // Position 6 + 3 bytes = 9 > 8 rolls, and the write lands at position 6 on disk.
    t.seek(SeekFrom::Start(6)).unwrap();
    assert_eq!(t.write(b"123").unwrap(), 3);
    assert!(t.is_rolled());
    let (len, bytes) = disk_contents(t);
    assert_eq!(len, 9);
    assert_eq!(bytes, b"abXYef123".to_vec());
}

#[test]
fn write_vectored_exactly_max_size_stays_in_memory_and_more_rolls() {
    let mut t = spooled_tempfile(6);
    let n = t
        .write_vectored(&[IoSlice::new(b"abc"), IoSlice::new(b"def")])
        .unwrap();
    assert_eq!(n, 6);
    assert!(!t.is_rolled());
    assert_eq!(read_all(&mut t), b"abcdef".to_vec());

    // Cursor is at 6; 0 + 1 extra byte across slices pushes past max_size.
    let n = t
        .write_vectored(&[IoSlice::new(b""), IoSlice::new(b"g")])
        .unwrap();
    assert_eq!(n, 1);
    assert!(t.is_rolled());

    let (len, bytes) = disk_contents(t);
    assert_eq!(len, 7);
    assert_eq!(bytes, b"abcdefg".to_vec());
}

#[test]
fn write_vectored_includes_cursor_position_in_rollover_check() {
    let mut t = spooled_tempfile(6);
    assert_eq!(t.write(b"abcd").unwrap(), 4);
    t.seek(SeekFrom::Start(3)).unwrap();
    // 3 + 1 + 1 = 5 <= 6: stays in memory.
    let n = t
        .write_vectored(&[IoSlice::new(b"X"), IoSlice::new(b"Y")])
        .unwrap();
    assert_eq!(n, 2);
    assert!(!t.is_rolled());
    assert_eq!(read_all(&mut t), b"abcXY".to_vec());

    // 5 + 1 + 1 = 7 > 6: rolls before writing.
    t.seek(SeekFrom::Start(5)).unwrap();
    let n = t
        .write_vectored(&[IoSlice::new(b"1"), IoSlice::new(b"2")])
        .unwrap();
    assert!(t.is_rolled());
    assert!(n >= 1);
    let (_, bytes) = disk_contents(t);
    assert_eq!(&bytes[..6], b"abcXY1");
}

#[test]
fn write_at_huge_cursor_position_does_not_overflow() {
    // Seeking an in-memory cursor near u64::MAX is allowed; the rollover check
    // must saturate instead of overflowing, so writing reports an error
    // (the disk file cannot seek there) rather than panicking or writing in memory.
    let mut t = spooled_tempfile(16);
    assert_eq!(t.seek(SeekFrom::Start(u64::MAX - 2)).unwrap(), u64::MAX - 2);
    assert!(!t.is_rolled());
    assert!(t.write(b"abcde").is_err());
}

#[test]
fn write_vectored_at_huge_cursor_position_does_not_overflow() {
    let mut t = spooled_tempfile(16);
    assert_eq!(t.seek(SeekFrom::Start(u64::MAX - 2)).unwrap(), u64::MAX - 2);
    assert!(t
        .write_vectored(&[IoSlice::new(b"abc"), IoSlice::new(b"de")])
        .is_err());
}
